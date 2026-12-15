package music

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/google/uuid"
)

func TestLibraryDownloadPrivacyAndRoomLifetime(t *testing.T) {
	var c libraryControl
	room := uuid.New()
	current := musicbot.Track{ID: "first", Title: "Test song", Source: musicbot.Remote}
	states := map[string]string{"first": "pending", "other": "error"}
	if got := c.roomDownloads(room, current, states); len(got) != 1 || got[0].Status != "pending" || got[0].Title != "Test song" {
		t.Fatalf("download %v", got)
	}
	if got := c.roomDownloads(uuid.New(), musicbot.Track{}, states); len(got) != 0 {
		t.Fatal("private playback leaked to another room")
	}
	states["first"] = "error"
	if got := c.roomDownloads(room, musicbot.Track{}, states); len(got) != 1 || got[0].Status != "error" {
		t.Fatalf("failure after playback stopped %v", got)
	}
	c.recent[0].at = time.Now().Add(-11 * time.Minute)
	if got := c.roomDownloads(room, musicbot.Track{}, states); len(got) != 0 {
		t.Fatal("kept an expired playback")
	}
}

func TestLibrarySocketAndCatalogInvalidation(t *testing.T) {
	if newLibraryControl("") != nil || newLibraryControl("http://example.test/control.sock") != nil {
		t.Fatal("control endpoint must be a filesystem path")
	}
	dir, err := os.MkdirTemp("", "music-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	index := filepath.Join(dir, musicbot.CacheIndex)
	if err := os.Mkdir(index, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(index, "control.sock")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	var revision atomic.Int64
	revision.Store(1)
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/library":
			fmt.Fprintf(w, `{"revision":"%d","downloads":{}}`, revision.Load())
		case r.Method == http.MethodDelete && r.URL.Path == "/library/commons-14/hash":
			revision.Add(1)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})}
	go func() { _ = server.Serve(listener) }()
	defer server.Close()
	m := Module{library: newLibraryControl(path)}
	ctx := context.Background()
	if got := m.librarySnapshot(ctx); got.Revision != "1" {
		t.Fatalf("initial revision %q", got.Revision)
	}
	m.cacheAt = time.Now()
	if status := m.library.remove(ctx, "commons-14", "hash"); status != 204 {
		t.Fatalf("delete status %d", status)
	}
	m.library.checked = time.Time{}
	if got := m.librarySnapshot(ctx); got.Revision != "2" || !m.cacheAt.IsZero() {
		t.Fatal("stale catalog after a change")
	}
}
