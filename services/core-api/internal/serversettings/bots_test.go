package serversettings

import (
	"strings"
	"testing"
)

func TestMusicBanner(t *testing.T) {
	if err := (Bots{}).ValidateMusicBanner(); err != nil {
		t.Fatal("omitted banner rejected")
	}
	for _, value := range []string{"vinyl", "orbit", "spectrum", "wave"} {
		if err := (Bots{MusicBotBanner: &value}).ValidateMusicBanner(); err != nil {
			t.Errorf("%s: %v", value, err)
		}
	}
	for _, value := range []string{"", "Wave", "wave ", "external", "https://example.com/image"} {
		if err := (Bots{MusicBotBanner: &value}).ValidateMusicBanner(); err == nil {
			t.Errorf("unexpected banner accepted: %q", value)
		}
	}
}

func TestMusicName(t *testing.T) {
	var legacy Bots
	if err := legacy.NormalizeMusicName(); err != nil || legacy.MusicBotName != nil {
		t.Fatal("omitted name would overwrite a configured name")
	}
	for in, want := range map[string]string{
		"": "Lyra", "    ": "Lyra", "  Маяк ♫ ": "Маяк ♫", strings.Repeat("ё", 32): strings.Repeat("ё", 32),
	} {
		bots := Bots{MusicBotName: &in}
		if err := bots.NormalizeMusicName(); err != nil || *bots.MusicBotName != want {
			t.Errorf("normalize %q: got %q with error %v", in, *bots.MusicBotName, err)
		}
	}
	for _, invalid := range []string{strings.Repeat("ё", 33), "two\nlines", "B\u202eme", "E\x00vil", "\u200b"} {
		bots := Bots{MusicBotName: &invalid}
		if err := bots.NormalizeMusicName(); err == nil {
			t.Errorf("accepted %q", invalid)
		}
	}
}
