package musicbot

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
)

func TestCachePolicyOnlyReachesPinnedMusicService(t *testing.T) {
	type observed struct{ query, cache, alias string }
	requests := make(chan observed, 4)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests <- observed{r.URL.RawQuery, r.Header.Get("X-Cirvo-Cache"), r.Header.Get("X-Cirvo-Contributor")}
		w.Header().Set("Content-Type", "audio/ogg")
		_, _ = w.Write([]byte("OggS fixture"))
	})
	internal := httptest.NewServer(handler)
	defer internal.Close()
	external := httptest.NewTLSServer(handler)
	defer external.Close()
	transport := http.DefaultTransport
	http.DefaultTransport = external.Client().Transport
	defer func() { http.DefaultTransport = transport }()
	endpoint := internal.URL + "/catalog.json"
	t.Setenv("CIRVO_MUSIC_CATALOG_INTERNAL_URL", endpoint)
	alias := uuid.NewString()
	save := &CachePolicy{Save: true, Contributor: alias}
	for _, test := range []struct {
		url    string
		policy *CachePolicy
		want   observed
	}{
		{endpoint, nil, observed{}},
		{endpoint, save, observed{cache: "save", alias: alias}},
		{endpoint, &CachePolicy{Save: false, Contributor: alias}, observed{query: "temporary=1"}},
		{external.URL + "/catalog.json", save, observed{}},
	} {
		track := newTrack(Remote, "commons/42.opus", "Song")
		track.CachePolicy = test.policy
		payload, _ := json.Marshal(track)
		if strings.Contains(string(payload), alias) {
			t.Fatal("music alias exposed in serialized playback data")
		}
		reader, err := Open(context.Background(), "", test.url, track)
		if err != nil {
			t.Fatal(err)
		}
		_ = reader.Close()
		if got := <-requests; got != test.want {
			t.Fatalf("got %+v, want %+v", got, test.want)
		}
	}
}

func TestCacheOptOutRejectsOldCatalogWithoutFallback(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RawQuery != "temporary=1" {
			t.Error("unsafe fallback to persistent playback")
		}
		w.WriteHeader(404)
	}))
	defer server.Close()
	endpoint := server.URL + "/catalog.json"
	t.Setenv("CIRVO_MUSIC_CATALOG_INTERNAL_URL", endpoint)
	track := newTrack(Remote, "commons/42.opus", "Test")
	track.CachePolicy = &CachePolicy{}
	if stream, err := Open(context.Background(), "", endpoint, track); err == nil {
		_ = stream.Close()
		t.Fatal("unexpected old-catalog success")
	}
}

func TestManagedRecordingRequiresIndexAndSameFile(t *testing.T) {
	root := t.TempDir()
	cache := filepath.Join(root, "saved")
	dir := filepath.Join(cache, CacheIndex)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(cache, "Artist"), 0700); err != nil {
		t.Fatal(err)
	}
	write := func(file, data string) {
		t.Helper()
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	const relative = "Artist/Song.opus"
	name := filepath.Join(cache, relative)
	index := filepath.Join(dir, "commons-42.json")
	write(name, "fixture")
	write(name+".cirvo.json", `{"title":"Artist — Song","mediaPath":"commons/42.opus","sourcePage":"https://commons.wikimedia.org/wiki/File:Song.ogg"}`)
	tracks, err := ListLocal(root, "")
	if err != nil || len(tracks) != 1 {
		t.Fatalf("tracks: %v %v", tracks, err)
	}
	track := tracks[0]
	if _, _, ok := ManagedRecording(root, cache, track); ok {
		t.Fatal("unindexed import was deletable")
	}
	write(index, `{"path":"Artist/Song.opus"}`)
	key, hash, ok := ManagedRecording(root, cache, track)
	if !ok || key != "commons-42" || hash != fmt.Sprintf("%x", sha256.Sum256([]byte(relative))) {
		t.Fatalf("managed reference %s %s %v", key, hash, ok)
	}
	asJSON, _ := json.Marshal(track)
	if strings.Contains(string(asJSON), "commons/42.opus") || strings.Contains(string(asJSON), track.Location) {
		t.Fatal("internal location leaked")
	}
	if folders, err := ListFolders(root); err != nil || strings.Contains(strings.Join(folders, " "), CacheIndex) || ValidFolder(root, "saved/"+CacheIndex) {
		t.Fatal("private cache index offered as a folder")
	}
	write(filepath.Join(cache, "Artist", "Other.opus"), "unrelated")
	for _, bad := range []string{`{"path":"Artist/Other.opus"}`, `{"path":"../saved/Artist/Song.opus"}`, `{"path":"Artist/Song.opus","audio":[1,1]}`} {
		write(index, bad)
		if _, _, ok := ManagedRecording(root, cache, track); ok {
			t.Errorf("wrong target accepted %s", bad)
		}
	}
}
