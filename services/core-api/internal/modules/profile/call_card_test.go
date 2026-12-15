package profile

import (
	"testing"

	"github.com/google/uuid"
)

func TestParseCallCard(t *testing.T) {
	str := func(s string) *string { return &s }
	id := uuid.New()
	for _, tc := range []struct {
		mode  *string
		media *string
		want  string
		valid bool
	}{
		{nil, nil, "", true},
		{str(""), nil, "glass", true},
		{str("banner"), nil, "banner", true},
		{str("profile"), str(""), "profile", true},
		{str("#A1d8f8,#000000"), nil, "#a1d8f8,#000000", true},
		{str("custom"), str(id.String()), "custom", true},
		{str("custom"), nil, "", false},
		{str("custom"), str(""), "", false},
		{str("custom"), str(uuid.Nil.String()), "", false},
		{nil, str(id.String()), "", false},
		{str("custom"), str("invalid"), "", false},
		{str("glass"), str(id.String()), "", false},
		{str("#123,#ffffff"), nil, "", false},
		{str("#000000,#ffffff; color:red"), nil, "", false},
		{str("url(image)"), nil, "", false},
	} {
		got, media, ok := parseCallCard(tc.mode, tc.media)
		if ok != tc.valid || (ok && (got != tc.want || ((got == "custom") != (media != nil)) || media != nil && *media != id)) {
			t.Errorf("want %q valid=%t, got %q media=%v valid=%t", tc.want, tc.valid, got, media, ok)
		}
	}
}
