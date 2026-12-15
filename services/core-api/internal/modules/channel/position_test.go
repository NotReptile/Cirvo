package channel

import "testing"

func TestPositionOnly(t *testing.T) {
	pos, category, private := 0, "", false
	for _, tc := range []struct {
		name string
		req  updateRequest
		want bool
	}{
		{"reorder", updateRequest{Position: &pos}, true},
		{"empty", updateRequest{}, false},
		{"remove category", updateRequest{Position: &pos, CategoryID: &category}, false},
		{"change privacy", updateRequest{Position: &pos, IsPrivate: &private}, false},
		{"archive", updateRequest{Archived: &private}, false},
	} {
		if got := tc.req.positionOnly(); got != tc.want {
			t.Errorf("%s: positionOnly() = %v, want %v", tc.name, got, tc.want)
		}
	}
}
