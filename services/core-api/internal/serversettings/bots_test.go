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

func TestBotArtwork(t *testing.T) {
	var s Bots
	if err := s.ValidateArtwork(); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"valley", "aurora"} {
		s.AssistantBanner = &name
		if err := s.ValidateArtwork(); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"", "wave", "Aurora", "https://example.com/image"} {
		s.AssistantBanner = &name
		if err := s.ValidateArtwork(); err == nil {
			t.Fatalf("unexpected assistant preset: %s", name)
		}
	}
	s.AssistantBanner = nil
	for _, field := range []**string{&s.AssistantAvatarMediaID, &s.AssistantBannerMediaID, &s.MusicBotAvatarMediaID, &s.MusicBotBannerMediaID} {
		for _, good := range []string{"", "a7a5a675-fd50-4a81-ac57-43f07e37054d"} {
			*field = &good
			if err := s.ValidateArtwork(); err != nil {
				t.Fatal(err)
			}
		}
		for _, bad := range []string{"blob:temporary", "00000000-0000-0000-0000-000000000000", "../image.png", "https://example.com"} {
			*field = &bad
			if err := s.ValidateArtwork(); err == nil {
				t.Fatalf("invalid bot image accepted: %s", bad)
			}
		}
		*field = nil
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
