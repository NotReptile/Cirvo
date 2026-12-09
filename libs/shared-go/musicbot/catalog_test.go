package musicbot

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestSearchPrioritizesLocalAndToleratesTransposedLetters(t *testing.T) {
	local := newTrack(Local, "morning.opus", "Northbound – Morning Lights")
	remoteDuplicate := newTrack(Remote, "morning.opus", "Northbound - Morning Lights")
	remoteLive := newTrack(Remote, "live.opus", "Northbound - Morning Lights (Live)")
	unrelated := newTrack(Local, "instrumental.opus", "Acoustic instrumental")
	got := Search([]Track{remoteDuplicate, remoteLive, unrelated, local}, "Nrothbound monring lights", 10)
	if !reflect.DeepEqual(got, []Track{local, remoteLive}) {
		t.Fatalf("got %#v, want the local copy followed by the remote live version", got)
	}
}

func TestLibraryBytesUsesOnlyTheSelectedFolder(t *testing.T) {
	root := t.TempDir()
	for name, content := range map[string]string{"album/song.opus": "audio", "album/cover.webp": "art", "elsewhere/track.opus": "another song"} {
		full := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(full), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	size, err := LibraryBytes(context.Background(), root, "album")
	if err != nil || size != 8 {
		t.Fatalf("size=%d err=%v", size, err)
	}
	if _, err := LibraryBytes(context.Background(), root, "../"); err == nil {
		t.Fatal("accepted parent folder")
	}
}

func TestBoundedAudioReportsOverflow(t *testing.T) {
	for _, data := range []string{"opus", "opus-extra"} {
		r := &boundedAudio{ctx: context.Background(), reader: strings.NewReader(data), remaining: 4}
		body, err := io.ReadAll(r)
		if string(body) != "opus" || (data == "opus" && err != nil) || (data != "opus" && !errors.Is(err, errAudioLimit)) {
			t.Errorf("input %q: body = %q, err = %v", data, body, err)
		}
	}
}

func TestRemoteAudioWatchdogRunsOnlyWhileReading(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	const idle = 30 * time.Millisecond
	reader := &remoteAudio{ReadCloser: resp.Body, cancel: cancel, idle: idle}
	defer reader.Close()
	time.Sleep(2 * idle)
	if ctx.Err() != nil {
		t.Fatal("playback pacing triggered the remote watchdog")
	}
	if _, err := reader.Read(make([]byte, 1)); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("stalled read error = %v", err)
	}
}

func TestLocalFolderAndTrackStayInsideLibrary(t *testing.T) {
	root := t.TempDir()
	chosen := filepath.Join(root, "Chosen")
	if err := os.Mkdir(chosen, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(chosen, "Track.opus"), []byte("fixture"), 0o644); err != nil {
		t.Fatal(err)
	}
	folders, err := ListFolders(root)
	if err != nil || !reflect.DeepEqual(folders, []string{"", "Chosen"}) {
		t.Fatalf("folders = %#v, error = %v", folders, err)
	}
	tracks, err := ListLocal(root, "Chosen")
	if err != nil || len(tracks) != 1 || tracks[0].Title != "Track" {
		t.Fatalf("tracks = %#v, error = %v", tracks, err)
	}
	manifest := `{"items":[{"path":"Chosen/Track.opus","title":"Recording","artist":"Artist"}]}`
	if err := os.WriteFile(filepath.Join(root, localManifest), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	tracks, err = ListLocal(root, "Chosen")
	if err != nil || len(tracks) != 1 || tracks[0].Title != "Artist — Recording" {
		t.Fatalf("imported tracks = %#v, error = %v", tracks, err)
	}
	for _, invalid := range []string{"../Chosen", "Chosen/../Chosen", "/Chosen", "Chosen\\other"} {
		if ValidFolder(root, invalid) {
			t.Errorf("accepted folder %q", invalid)
		}
		if reader, err := Open(context.Background(), root, "", Track{Source: Local, Location: invalid + "/Track.opus"}); err == nil {
			reader.Close()
			t.Errorf("opened invalid track path %q", invalid)
		}
	}
	if err := os.Symlink(chosen, filepath.Join(root, "Alias")); err == nil {
		if ValidFolder(root, "Alias") {
			t.Error("accepted a symlink directory")
		}
		if reader, err := Open(context.Background(), root, "", Track{Source: Local, Location: "Alias/Track.opus"}); err == nil {
			reader.Close()
			t.Error("opened a track through a symlink")
		}
	}
}
