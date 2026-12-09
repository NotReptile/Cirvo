package role

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/NotReptile/Cirvo/libs/shared-go/channelacl"
	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/permission"
)

// LockHierarchy serializes decisions based on positions and membership with role writes.
func LockHierarchy(ctx context.Context, tx pgx.Tx, workspaceID uuid.UUID) error {
	var id uuid.UUID
	return tx.QueryRow(ctx, `select id from workspaces where id = $1 for update`, workspaceID).Scan(&id)
}

type Hierarchy struct {
	snapshot channelacl.Snapshot
	position int
}

func LoadHierarchy(ctx context.Context, tx pgx.Tx, workspaceID, userID uuid.UUID) (Hierarchy, error) {
	snapshot, err := permission.LoadWorkspace(ctx, tx, workspaceID, userID)
	if err != nil || !snapshot.Member {
		return Hierarchy{snapshot: snapshot}, err
	}
	var position int
	err = tx.QueryRow(ctx, `select coalesce(max(wr.position), -2147483648)
		 from workspace_roles wr where wr.workspace_id = $1 and
		 ((wr.system and wr.code = $3) or exists (
		    select 1 from workspace_role_members rm where rm.workspace_id = $1 and rm.role_id = wr.id and rm.user_id = $2))`,
		workspaceID, userID, snapshot.Role).Scan(&position)
	return Hierarchy{snapshot: snapshot, position: position}, err
}

func (h Hierarchy) Member() bool                         { return h.snapshot.Member }
func (h Hierarchy) Allows(action permission.Action) bool { return h.snapshot.Allows(action) }
func (h Hierarchy) owner() bool                          { return h.snapshot.Member && h.snapshot.Role == CodeOwner }

func (h Hierarchy) CanManageTarget(target Hierarchy, self bool) bool {
	return target.Member() && (self || !target.owner() && (h.owner() || h.position > target.position))
}

func (h Hierarchy) CanManageRole(code string, position int) bool {
	return h.owner() || code != CodeOwner && h.position > position
}

func (h Hierarchy) CanGrant(mask, existing []string) bool {
	for _, action := range mask {
		if !h.Allows(action) && !slices.Contains(existing, action) {
			return false
		}
	}
	return true
}

func (m *Module) beginRoleChange(w http.ResponseWriter, r *http.Request, workspaceID, actorID uuid.UUID, action permission.Action) (pgx.Tx, Hierarchy, bool) {
	ctx := r.Context()
	tx, err := m.db.Begin(ctx)
	if err != nil {
		roleWriteError(w, r)
		return nil, Hierarchy{}, false
	}
	err = LockHierarchy(ctx, tx, workspaceID)
	var actor Hierarchy
	if err == nil {
		actor, err = LoadHierarchy(ctx, tx, workspaceID, actorID)
	}
	if err == nil && actor.Allows(action) {
		return tx, actor, true
	}
	_ = tx.Rollback(ctx)
	switch {
	case errors.Is(err, pgx.ErrNoRows) || err == nil && !actor.Member():
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "workspace not visible")
	case err != nil:
		roleWriteError(w, r)
	default:
		roleForbidden(w, r)
	}
	return nil, Hierarchy{}, false
}

func roleWriteError(w http.ResponseWriter, r *http.Request) {
	sharedhttp.WriteError(w, r, http.StatusInternalServerError, sharedhttp.CodeInternal, "could not save role change")
}

func roleForbidden(w http.ResponseWriter, r *http.Request) {
	sharedhttp.WriteError(w, r, http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "role or permission is outside your authority")
}

type storedRole struct {
	code        string
	position    int
	mask        []string
	bot         *string
	system      bool
	heldByActor bool
}

func readRoleForChange(w http.ResponseWriter, r *http.Request, tx pgx.Tx, workspaceID, roleID, actorID uuid.UUID) (storedRole, bool) {
	var role storedRole
	err := tx.QueryRow(r.Context(), `select wr.code, wr.position, wr.base_action_mask, wr.bot_key, wr.system,
		exists (select 1 from workspace_role_members rm where rm.workspace_id = $1 and rm.role_id = $2 and rm.user_id = $3)
		or exists (select 1 from workspace_members wm where wm.workspace_id = $1 and wm.user_id = $3 and wm.role_code = wr.code)
		from workspace_roles wr where wr.workspace_id = $1 and wr.id = $2`, workspaceID, roleID, actorID).
		Scan(&role.code, &role.position, &role.mask, &role.bot, &role.system, &role.heldByActor)
	if errors.Is(err, pgx.ErrNoRows) {
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "role not found")
	} else if err != nil {
		roleWriteError(w, r)
	}
	return role, err == nil
}

func canChangeMemberRoles(w http.ResponseWriter, r *http.Request, tx pgx.Tx, actor Hierarchy, workspaceID, actorID, targetID uuid.UUID) bool {
	target, err := LoadHierarchy(r.Context(), tx, workspaceID, targetID)
	switch {
	case err != nil:
		roleWriteError(w, r)
	case !target.Member():
		sharedhttp.WriteError(w, r, http.StatusNotFound, sharedhttp.CodeResourceNotFound, "target user not in workspace")
	case !actor.CanManageTarget(target, actorID == targetID):
		roleForbidden(w, r)
	default:
		return true
	}
	return false
}

func (h Hierarchy) CanAssignByCode(ctx context.Context, tx pgx.Tx, workspaceID uuid.UUID, code string) (bool, error) {
	var position int
	var mask []string
	err := tx.QueryRow(ctx, `select position, base_action_mask from workspace_roles
		where workspace_id = $1 and code = $2`, workspaceID, code).Scan(&position, &mask)
	return err == nil && h.CanManageRole(code, position) && h.CanGrant(mask, nil), err
}
