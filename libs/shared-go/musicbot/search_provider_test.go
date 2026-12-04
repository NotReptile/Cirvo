package musicbot

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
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
