// Package bootstrap seeds the first owner user and default workspace when
// the database is empty. Runs once at process start; intended for fresh
// self-hosted installs.
package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/NotReptile/Cirvo/libs/shared-go/passwords"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	"github.com/NotReptile/Cirvo/services/core-api/internal/accountrules"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/role"
)

const (
	defaultWorkspaceSlug = "main"
	defaultWorkspaceName = "Главный сервер"
	defaultChannelName   = "general"

	roleOwner = "owner"
)

var slugRE = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{1,62}[a-z0-9])?$`)

// Config is read from env at startup.
type Config struct {
	Email         string
	Username      string
	Password      string
	DisplayName   string
	WorkspaceSlug string
	WorkspaceName string
}

func LoadFromEnv() Config {
	return Config{
		Email:         strings.ToLower(strings.TrimSpace(os.Getenv("CIRVO_BOOTSTRAP_EMAIL"))),
		Username:      strings.ToLower(strings.TrimSpace(os.Getenv("CIRVO_BOOTSTRAP_USERNAME"))),
		Password:      os.Getenv("CIRVO_BOOTSTRAP_PASSWORD"),
		DisplayName:   strings.TrimSpace(os.Getenv("CIRVO_BOOTSTRAP_DISPLAY_NAME")),
		WorkspaceSlug: strings.ToLower(strings.TrimSpace(os.Getenv("CIRVO_BOOTSTRAP_WORKSPACE_SLUG"))),
		WorkspaceName: strings.TrimSpace(os.Getenv("CIRVO_BOOTSTRAP_WORKSPACE_NAME")),
	}
}

// Run provisions the installation owner's account before the HTTP listener starts.
func Run(ctx context.Context, db *postgres.Pool, logger *slog.Logger, cfg Config) error {
	tx, err := db.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin bootstrap: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// Serialize replicas and concurrent account creation during first startup.
	if _, err := tx.Exec(ctx, `lock table users in share row exclusive mode`); err != nil {
		return fmt.Errorf("lock users: %w", err)
	}
	var hasUsers, hasRoot bool
	if err := tx.QueryRow(ctx, `select exists(select 1 from users), exists(select 1 from users where is_root)`).Scan(&hasUsers, &hasRoot); err != nil {
		return fmt.Errorf("check bootstrap state: %w", err)
	}
	if hasRoot {
		// В старых версиях регистрация тоже могла назначить root. Подтверждаем
		// прежнего установщика по данным, явно заданным на хосте оператором.
		if cfg.Email == "" || cfg.Username == "" || cfg.Password == "" {
			return nil
		}
		var id uuid.UUID
		var hash string
		err := tx.QueryRow(ctx, `select u.id, u.password_hash from users u
			join server_settings s on s.id and s.instance_owner_user_id is null
			where u.is_root and u.email = $1 and u.username = $2`, cfg.Email, cfg.Username).Scan(&id, &hash)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("check legacy owner: %w", err)
		}
		if passwords.Verify(hash, cfg.Password) != nil {
			return nil
		}
		if _, err := tx.Exec(ctx, `update server_settings set instance_owner_user_id = $1 where id and instance_owner_user_id is null`, id); err != nil {
			return fmt.Errorf("bind legacy owner: %w", err)
		}
		return tx.Commit(ctx)
	}
	if hasUsers {
		return errors.New("database contains users but no instance administrator; verify the installation owner offline")
	}

	if err := cfg.Validate(); err != nil {
		return fmt.Errorf("invalid bootstrap config: %w", err)
	}
	cfg = cfg.applyDefaults()

	hash, err := passwords.Hash(cfg.Password)
	if err != nil {
		return fmt.Errorf("hash bootstrap password: %w", err)
	}

	now := time.Now().UTC()
	userID := uuid.New()
	workspaceID := uuid.New()
	channelID := uuid.New()

	if _, err := tx.Exec(ctx,
		`insert into users (id, email, username, display_name, password_hash, is_root, created_at, updated_at)
		 values ($1, $2, $3, nullif($4, ''), $5, true, $6, $6)`,
		userID, cfg.Email, cfg.Username, cfg.DisplayName, hash, now,
	); err != nil {
		return fmt.Errorf("insert user: %w", err)
	}
	tag, err := tx.Exec(ctx, `update server_settings set instance_owner_user_id = $1
		where id and instance_owner_user_id is null`, userID)
	if err != nil {
		return fmt.Errorf("bind installation owner: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return errors.New("installation owner could not be bound")
	}

	if _, err := tx.Exec(ctx,
		`insert into workspaces (id, slug, name, owner_user_id, created_at, updated_at)
		 values ($1, $2, $3, $4, $5, $5)`,
		workspaceID, cfg.WorkspaceSlug, cfg.WorkspaceName, userID, now,
	); err != nil {
		return fmt.Errorf("insert workspace: %w", err)
	}

	if _, err := tx.Exec(ctx,
		`insert into workspace_members (workspace_id, user_id, role_code, joined_at)
		 values ($1, $2, $3, $4)`,
		workspaceID, userID, roleOwner, now,
	); err != nil {
		return fmt.Errorf("insert membership: %w", err)
	}

	if err := role.SeedDefaults(ctx, tx, workspaceID); err != nil {
		return fmt.Errorf("seed roles: %w", err)
	}
	if err := role.AssignSystemRole(ctx, tx, workspaceID, userID, role.CodeOwner); err != nil {
		return fmt.Errorf("assign owner role: %w", err)
	}

	if _, err := tx.Exec(ctx,
		`insert into channels (id, workspace_id, kind, name, is_private, position, created_at, updated_at)
		 values ($1, $2, 'text', $3, false, 0, $4, $4)`,
		channelID, workspaceID, defaultChannelName, now,
	); err != nil {
		return fmt.Errorf("insert default channel: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit: %w", err)
	}

	logger.Info("bootstrap admin created",
		"email", cfg.Email,
		"username", cfg.Username,
		"workspace_slug", cfg.WorkspaceSlug,
	)
	return nil
}

func (c Config) Validate() error {
	if accountrules.ValidateEmail(c.Email) != nil {
		return errors.New("CIRVO_BOOTSTRAP_EMAIL must be a valid email")
	}
	if accountrules.ValidateUsername(c.Username) != nil {
		return errors.New("CIRVO_BOOTSTRAP_USERNAME must be 3-32 chars of [a-z0-9_]")
	}
	if accountrules.ValidatePassword(c.Password) != nil {
		return errors.New("CIRVO_BOOTSTRAP_PASSWORD must be 8-72 bytes")
	}
	if c.WorkspaceSlug != "" && !slugRE.MatchString(c.WorkspaceSlug) {
		return errors.New("CIRVO_BOOTSTRAP_WORKSPACE_SLUG must match [a-z0-9-], length 3-64")
	}
	return nil
}

func (c Config) applyDefaults() Config {
	if c.WorkspaceSlug == "" {
		c.WorkspaceSlug = defaultWorkspaceSlug
	}
	if c.WorkspaceName == "" {
		c.WorkspaceName = defaultWorkspaceName
	}
	if c.DisplayName == "" {
		c.DisplayName = c.Username
	}
	return c
}
