package musicbot

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSearchCatalogAcceptsOnlyPinnedHTTPAndCommonsRecordings(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.URL.Query().Get("query"); got != "a piano piece" {
			t.Errorf("query = %q", got)
		}
		fmt.Fprint(w, `{"items":[
			{"path":"commons/123.opus","title":"A piano piece","sourcePage":"https://commons.wikimedia.org/wiki/File:Piece.ogg","license":"CC BY"},
			{"path":"../private.opus","title":"Traversal","sourcePage":"https://commons.wikimedia.org/wiki/File:Piece.ogg"},
			{"path":"other/234.opus","title":"Unexpected route","sourcePage":"https://commons.wikimedia.org/wiki/File:Piece.ogg"},
			{"path":"commons/456.opus","title":"Unexpected host","sourcePage":"https://example.test/wiki/File:Piece.ogg"}
		]}`)
	}))
	defer server.Close()
	pinned := server.URL + "/catalog.json"
	t.Setenv("CIRVO_MUSIC_CATALOG_INTERNAL_URL", pinned)
	tracks, err := ListRemote(context.Background(), pinned, "a piano piece")
	if err != nil {
		t.Fatal(err)
	}
	if len(tracks) != 1 || tracks[0].Location != "commons/123.opus" || tracks[0].Provider != "Wikimedia Commons" {
		t.Fatalf("unexpected catalog: %#v", tracks)
	}
	if _, err := ListRemote(context.Background(), server.URL+"/other-catalog", "a piano piece"); err == nil {
		t.Fatal("accepted an unapproved HTTP catalog")
	}
	if _, err := Open(context.Background(), "", pinned, Track{Source: Remote, Location: "other/234.opus"}); err == nil {
		t.Fatal("opened an unsupported media path on the pinned catalog")
	}
}

func TestArchiveTrackBecomesLocalWithoutLosingAttribution(t *testing.T) {
	root := t.TempDir()
	path := "archive/open-album/" + strings.Repeat("a", 64) + ".opus"
	if got := onlineProvider(path, "https://archive.org/details/different-item"); got != "" {
		t.Fatal("accepted a source page unrelated to its recording")
	}
	name := filepath.Join(root, "safe.opus")
	if err := os.WriteFile(name, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	attribution := fmt.Sprintf(`{"title":"Test Record","mediaPath":%q,"sourcePage":"https://archive.org/details/open-album","license":"https://creativecommons.org/licenses/by/4.0/"}`, path)
	if err := os.WriteFile(name+".cirvo.json", []byte(attribution), 0600); err != nil {
		t.Fatal(err)
	}
	tracks, err := ListLocal(root, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(tracks) != 1 || tracks[0].Source != Local || tracks[0].Provider != "Internet Archive" || tracks[0].Title != "Test Record" {
		t.Fatalf("local attribution lost: %#v", tracks)
	}
	remote := newTrack(Remote, path, "Test Record")
	matches := Search(append(tracks, remote), "Test Record", 40)
	if len(matches) != 1 || matches[0].Source != Local {
		t.Fatalf("cached local track did not take priority: %#v", matches)
	}
}

func TestVideoProvidersRequireMatchingPublicSource(t *testing.T) {
	const youtube = "abcdefgh123"
	const rutube = "0123456789abcdef0123456789abcdef"
	tests := []struct{ location, page, provider string }{
		{"youtube/" + youtube + ".opus", "https://www.youtube.com/watch?v=" + youtube, "YouTube"},
		{"rutube/" + rutube + ".opus", "https://rutube.ru/video/" + rutube + "/", "RUTUBE"},
		{"rutube/" + rutube + ".opus", "https://rutube.ru/video/" + rutube + "/?private=1", ""},
		{"youtube/" + youtube + ".opus", "https://www.youtube.com.example.test/watch?v=" + youtube, ""},
		{"youtube/private/" + youtube + ".opus", "https://www.youtube.com/watch?v=" + youtube, ""},
	}
	for _, tt := range tests {
		if got := onlineProvider(tt.location, tt.page); got != tt.provider {
			t.Errorf("provider(%q, %q) = %q, want %q", tt.location, tt.page, got, tt.provider)
		}
	}
}
