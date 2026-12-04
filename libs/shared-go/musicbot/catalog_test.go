package musicbot

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"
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
