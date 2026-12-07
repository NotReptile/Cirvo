package musicbot

import "testing"

func TestSearchNumberedRecordings(t *testing.T) {
	tracks := []Track{
		{Title: "Artist — The Suite III", Source: Local},
		{Title: "Artist — The Suite 20", Source: Local},
		{Title: "Artist — Suite II", Source: Remote},
	}
	for _, query := range []string{"suite 2", "Artist The Suite 2", "suite ii"} {
		found := Search(tracks, query, 20)
		if len(found) != 1 || found[0].Title != tracks[2].Title {
			t.Errorf("%q matched %+v", query, found)
		}
	}
}
