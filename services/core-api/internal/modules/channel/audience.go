package channel

import (
	"context"
	"net/http"

	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/auditlog"
	"github.com/NotReptile/Cirvo/services/core-api/internal/authctx"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/permission"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type audienceView struct {
	Restricted     bool        `json:"restricted"`
	Roles          []string    `json:"roles"`
	Members        []uuid.UUID `json:"members"`
	AvailableRoles []string    `json:"availableRoles"`
	Legacy         bool        `json:"legacy"`
}

func (m *Module) channelAudience(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	actor := authctx.MustUserID(ctx)
	id, ok := parseUUID(r, "channelId")
	if !ok {
		sharedhttp.WriteError(w, r, 400, sharedhttp.CodeValidationFailed, "invalid channel id")
		return
	}
	scope, visible := Resolve(ctx, m.db, id, actor)
	if !visible || scope.WorkspaceID == uuid.Nil {
		sharedhttp.WriteError(w, r, 404, sharedhttp.CodeResourceNotFound, "channel not visible")
		return
	}
	_, _, allowed := permission.Authorize(ctx, m.db, scope.WorkspaceID, actor, permission.ChannelUpdate)
	_, _, manageMembers := permission.Authorize(ctx, m.db, scope.WorkspaceID, actor, permission.ChannelManageMembers)
	if !allowed || !manageMembers {
		sharedhttp.WriteError(w, r, 403, sharedhttp.CodeAuthorizationDenied, "cannot manage channel audience")
		return
	}
	dbError := func() {
		sharedhttp.WriteError(w, r, 500, sharedhttp.CodeInternal, "could not load or save channel audience")
	}
	if r.Method == http.MethodGet {
		var view audienceView
		err := m.db.QueryRow(ctx, `select c.is_private,
    array(select role_code from channel_role_overrides where channel_id=c.id and 'channel.view'=any(granted_actions) and not 'channel.view'=any(denied_actions) order by role_code),
    array(select wm.user_id from workspace_members wm left join channel_user_overrides u on u.channel_id=c.id and u.user_id=wm.user_id
      where wm.workspace_id=c.workspace_id and not coalesce('channel.view'=any(u.denied_actions),false)
      and ('channel.view'=any(u.granted_actions) or exists(select 1 from channel_members cm where cm.channel_id=c.id and cm.user_id=wm.user_id)) order by wm.user_id),
    array(select code from workspace_roles where workspace_id=c.workspace_id and code<>'owner' and bot_key is null order by position desc,name),
    exists(select 1 from channel_role_overrides where channel_id=c.id and 'channel.view'=any(denied_actions)) or
    exists(select 1 from channel_user_overrides where channel_id=c.id and 'channel.view'=any(denied_actions)) or
    (not c.audience_configured and (exists(select 1 from category_role_overrides where category_id=c.category_id and ('channel.view'=any(denied_actions) or 'channel.view'=any(granted_actions))) or
    (not c.is_private and (exists(select 1 from channel_role_overrides where channel_id=c.id and 'channel.view'=any(granted_actions)) or exists(select 1 from channel_user_overrides where channel_id=c.id and 'channel.view'=any(granted_actions))))))
    from channels c where c.id=$1`, id).Scan(&view.Restricted, &view.Roles, &view.Members, &view.AvailableRoles, &view.Legacy)
		if err != nil {
			dbError()
			return
		}
		sharedhttp.WriteJSON(w, 200, view)
		return
	}
	var req struct {
		Restricted *bool       `json:"restricted"`
		Roles      []string    `json:"roles"`
		Members    []uuid.UUID `json:"members"`
	}
	if err := sharedhttp.ReadJSON(w, r, &req); err != nil || req.Restricted == nil || req.Roles == nil || req.Members == nil || (scope.Kind == "forum" && *req.Restricted) {
		sharedhttp.WriteError(w, r, 400, sharedhttp.CodeValidationFailed, "invalid channel audience")
		return
	}
	tx, err := m.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.Serializable})
	if err != nil {
		dbError()
		return
	}
	defer tx.Rollback(ctx)
	var valid bool
	err = tx.QueryRow(ctx, `select
   (select count(*) from workspace_roles where workspace_id=$1 and code<>'owner' and bot_key is null and code=any($2::text[]))=cardinality($2::text[]) and
   (select count(*) from workspace_members where workspace_id=$1 and user_id=any($3::uuid[]))=cardinality($3::uuid[])`, scope.WorkspaceID, req.Roles, req.Members).Scan(&valid)
	if err != nil {
		dbError()
		return
	}
	if !valid {
		sharedhttp.WriteError(w, r, 400, sharedhttp.CodeValidationFailed, "select roles and people from this server")
		return
	}
	if err = setAudience(ctx, tx, id, scope.WorkspaceID, actor, *req.Restricted, req.Roles, req.Members); err != nil {
		dbError()
		return
	}
	if err = tx.Commit(ctx); err != nil {
		dbError()
		return
	}
	auditlog.Record(ctx, m.db, m.logger, auditlog.Entry{ActorID: actor, WorkspaceID: scope.WorkspaceID, Action: auditlog.ActionChannelPermissionsUpdated, TargetType: "channel", TargetID: id.String()})
	permission.PublishChanged(ctx, m.publisher, scope.WorkspaceID)
	w.WriteHeader(http.StatusNoContent)
}

// Other channel actions, such as message.write, are independent of membership.
func setAudience(ctx context.Context, tx pgx.Tx, channel, workspace, actor uuid.UUID, restricted bool, roles []string, members []uuid.UUID) error {
	batch := &pgx.Batch{}
	batch.Queue(`update channels set is_private=$2,audience_configured=true,updated_at=now() where id=$1`, channel, restricted)
	batch.Queue(`update channel_role_overrides set granted_actions=array_remove(granted_actions,'channel.view'),denied_actions=array_remove(denied_actions,'channel.view')
   where channel_id=$1 and ('channel.view'=any(granted_actions) or 'channel.view'=any(denied_actions))`, channel)
	batch.Queue(`update channel_user_overrides set granted_actions=array_remove(granted_actions,'channel.view'),denied_actions=array_remove(denied_actions,'channel.view')
   where channel_id=$1 and ('channel.view'=any(granted_actions) or 'channel.view'=any(denied_actions))`, channel)
	if restricted {
		batch.Queue(`delete from channel_members where channel_id=$1 and not (user_id=any($2::uuid[]))`, channel, members)
		batch.Queue(`insert into channel_members(channel_id,user_id) select $1,unnest($2::uuid[]) on conflict do nothing`, channel, members)
		batch.Queue(`insert into channel_role_overrides(channel_id,role_id,role_code,granted_actions,updated_by_user_id)
    select $1,id,code,array['channel.view'],$4 from workspace_roles where workspace_id=$2 and code=any($3::text[]) and bot_key is null
    on conflict(channel_id,role_code) do update set granted_actions=array_append(channel_role_overrides.granted_actions,'channel.view'),role_id=excluded.role_id,updated_by_user_id=excluded.updated_by_user_id,updated_at=now()`, channel, workspace, roles, actor)
	}
	return tx.SendBatch(ctx, batch).Close()
}
