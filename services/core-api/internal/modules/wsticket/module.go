package wsticket

import (
	"net/http"
	"time"

	"github.com/google/uuid"

	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/libs/shared-go/postgres"
	sharedticket "github.com/NotReptile/Cirvo/libs/shared-go/wsticket"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/routing"
)

type Module struct {
	db    *postgres.Pool
	store *sharedticket.Store
}

func NewModule(db *postgres.Pool, store *sharedticket.Store) *Module {
	return &Module{db: db, store: store}
}

func (m *Module) RegisterRoutes(router routing.Router) {
	router.Protected("POST /api/v1/realtime/ticket", m.realtime)
	router.Protected("POST /api/v1/channels/{channelId}/voice/sfu-ticket", m.sfu)
}

func (m *Module) realtime(w http.ResponseWriter, r *http.Request) {
	m.issue(w, r, sharedticket.Claims{
		Purpose: sharedticket.PurposeRealtime, UserID: authctx.MustUserID(r.Context()), SessionID: mustSession(r),
	})
}

func (m *Module) sfu(w http.ResponseWriter, r *http.Request) {
	channelID, err := uuid.Parse(r.PathValue("channelId"))
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid channel id")
		return
	}
	userID := authctx.MustUserID(r.Context())
	sessionID := mustSession(r)
	var expected *uuid.UUID
	if raw := r.URL.Query().Get("membershipId"); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil {
			sharedhttp.WriteError(w, r, http.StatusBadRequest, sharedhttp.CodeValidationFailed, "invalid membership id")
			return
		}
		expected = &id
	}
	var membershipID uuid.UUID
	err = m.db.QueryRow(r.Context(), `
		select cp.membership_id from channel_participants cp join channels c on c.id = cp.channel_id
		where cp.channel_id = $1 and cp.user_id = $2 and cp.session_id = $3 and c.archived_at is null
		and (cp.lease_expires_at is null or cp.lease_expires_at > now())
		and ($4::uuid is null or cp.membership_id = $4)`,
		channelID, userID, sessionID, expected).Scan(&membershipID)
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusForbidden, sharedhttp.CodeAuthorizationDenied, "join the voice channel first")
		return
	}
	m.issue(w, r, sharedticket.Claims{
		Purpose: sharedticket.PurposeSFU, UserID: userID, SessionID: sessionID, ChannelID: channelID, MembershipID: membershipID,
	})
}

func (m *Module) issue(w http.ResponseWriter, r *http.Request, claims sharedticket.Claims) {
	if claims.SessionID == uuid.Nil {
		sharedhttp.WriteError(w, r, http.StatusUnauthorized, sharedhttp.CodeAuthenticationFailed, "no session")
		return
	}
	ticket, expires, err := m.store.Issue(r.Context(), claims)
	if err != nil {
		sharedhttp.WriteError(w, r, http.StatusServiceUnavailable, sharedhttp.CodeInternal, "ticket service unavailable")
		return
	}
	sharedhttp.WriteJSON(w, http.StatusOK, map[string]string{
		"ticket": ticket, "expiresAt": expires.Format(time.RFC3339Nano),
	})
}

func mustSession(r *http.Request) uuid.UUID {
	id, _ := authctx.SessionID(r.Context())
	return id
}
