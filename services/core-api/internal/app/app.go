package app

import (
	"context"
	"net/http"
	"os"

	sharedhttp "github.com/NotReptile/Cirvo/libs/shared-go/httpx"
	sharedticket "github.com/NotReptile/Cirvo/libs/shared-go/wsticket"
	"github.com/NotReptile/Cirvo/services/core-api/internal/assistant"
	"github.com/NotReptile/Cirvo/services/core-api/internal/deps"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/attachment"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/audit"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/auth"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/call"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/category"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/channel"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/dm"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/friend"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/ice"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/invite"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/message"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/music"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/notification"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/profile"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/role"
	servermod "github.com/NotReptile/Cirvo/services/core-api/internal/modules/server"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/system"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/voice"
	"github.com/NotReptile/Cirvo/services/core-api/internal/modules/workspace"
	ticketmod "github.com/NotReptile/Cirvo/services/core-api/internal/modules/wsticket"
	"github.com/NotReptile/Cirvo/services/core-api/internal/routing"
)

type Module interface {
	RegisterRoutes(router routing.Router)
}

type Server struct {
	serviceName string
	version     string
	deps        deps.Container
	mux         *http.ServeMux
	router      *Router
	voice       *voice.Module
	profile     *profile.Module
}

func NewServer(serviceName, version string, container deps.Container) *Server {
	mux := http.NewServeMux()
	authenticator := NewAuthenticator(container.DB, container.JWT)
	router := NewRouter(mux, authenticator)

	server := &Server{
		serviceName: serviceName,
		version:     version,
		deps:        container,
		mux:         mux,
		router:      router,
		profile:     profile.NewModule(container.DB, container.Publisher, container.Logger),
		voice:       voice.NewModule(container.DB, container.Publisher, ice.SFUEnabled(), container.Logger),
	}

	server.registerBaseRoutes()
	assistantRuntime := assistant.New(container.DB, os.Getenv("CIRVO_ASSISTANT_OLLAMA_URL"), os.Getenv("CIRVO_ASSISTANT_API_KEY"), container.Logger)
	messageMod := message.NewModule(container.DB, container.Publisher, container.Settings, assistantRuntime, container.Logger)
	server.registerModules(
		auth.NewModule(container.DB, container.JWT, container.Limiter, container.Settings, container.Logger),
		call.NewModule(container.DB, container.Publisher, messageMod, container.Logger),
		server.profile,
		workspace.NewModule(container.DB, container.Settings, container.Publisher, container.Logger),
		role.NewModule(container.DB, container.Logger, container.Publisher),
		channel.NewModule(container.DB, container.Publisher, container.Settings, messageMod, container.Logger),
		category.NewModule(container.DB, container.Publisher, container.Logger),
		dm.NewModule(container.DB, container.Publisher, container.Logger),
		friend.NewModule(container.DB, container.Publisher, container.Logger),
		messageMod,
		music.NewModule(container.DB),
		notification.NewModule(container.DB, container.Logger),
		attachment.NewModule(container.DB, container.ObjectStore, container.Limiter, container.Settings, container.Logger),
		invite.NewModule(container.DB, container.Limiter, messageMod, container.Logger),
		server.voice,
		audit.NewModule(container.DB),
		ice.NewModule(),
		ticketmod.NewModule(container.DB, sharedticket.New(container.Redis.Client)),
		servermod.NewModule(container.DB, container.Settings, container.ObjectStore, assistantRuntime, messageMod, container.Logger),
		system.NewModule(container.ObjectStore),
	)

	return server
}

func (s *Server) RunPresenceExpiry(ctx context.Context) { s.profile.RunExpiry(ctx) }

func (s *Server) RunVoiceLeaseSweep(ctx context.Context) {
	s.voice.RunLeaseSweep(ctx)
}

func (s *Server) Handler() http.Handler {
	h := sharedhttp.WithRequestID(s.mux)
	h = sharedhttp.AccessLog(s.deps.Logger, h)
	h = sharedhttp.Recover(s.deps.Logger, h)
	if cors := s.deps.CORS; cors != nil {
		h = cors(h)
	}
	return h
}

func (s *Server) registerBaseRoutes() {
	s.mux.Handle("/healthz", sharedhttp.HealthHandler(s.serviceName, s.version))
}

func (s *Server) registerModules(modules ...Module) {
	for _, module := range modules {
		module.RegisterRoutes(s.router)
	}
}
