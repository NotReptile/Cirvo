//go:build smoke

package smoketests

import (
	"bytes"
	"context"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"testing"
)

func uploadCardFixture(t *testing.T, token, contentType string) string {
	t.Helper()
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	header := textproto.MIMEHeader{}
	header.Set("Content-Disposition", `form-data; name="file"; filename="card.png"`)
	header.Set("Content-Type", contentType)
	part, err := writer.CreatePart(header)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(pngBytes); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodPost, baseURL+"/api/v1/uploads", &buf)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != http.StatusCreated {
		t.Fatalf("upload failed, HTTP %d: %v", resp.StatusCode, err)
	}
	var media idView
	mustJSON(t, raw, &media)
	return media.ID
}

func TestProfileCallCard(t *testing.T) {
	author, reader := registerFresh(t), registerFresh(t)
	workspaceID := createWorkspace(t, author.AccessToken)
	request := func(method, path, token string, body any, status int) []byte {
		t.Helper()
		code, raw := doReq(t, method, path, token, body)
		if code != status {
			t.Fatalf("%s %s: got %d, want %d", method, path, code, status)
		}
		return raw
	}
	var invite struct{ Code string }
	mustJSON(t, request("POST", "/api/v1/workspaces/"+workspaceID+"/invites", author.AccessToken, map[string]int{"maxUses": 1}, 201), &invite)
	request("POST", "/api/v1/invites/"+invite.Code+"/accept", reader.AccessToken, nil, 200)
	dmRequest := map[string]string{"userId": author.User.ID}
	request("POST", "/api/v1/dm", reader.AccessToken, dmRequest, 201)

	type appearance struct {
		UserID, CallCard, CallCardMediaID, BannerMediaID, ProfileTheme string
	}
	const self = "/api/v1/users/me"
	public := "/api/v1/users/" + author.User.ID
	check := func(want appearance) {
		t.Helper()
		for _, raw := range [][]byte{
			request("GET", self, author.AccessToken, nil, 200),
			request("GET", public, reader.AccessToken, nil, 200),
		} {
			var got appearance
			mustJSON(t, raw, &got)
			if got != want {
				t.Fatalf("profile %+v, want %+v", got, want)
			}
		}
		want.UserID = author.User.ID
		var members struct{ Items []appearance }
		mustJSON(t, request("GET", "/api/v1/workspaces/"+workspaceID+"/members", reader.AccessToken, nil, 200), &members)
		found := false
		for _, m := range members.Items {
			if m == want {
				found = true
			}
		}
		if !found {
			t.Fatalf("missing member %+v", want)
		}
		var opened struct{ Peer appearance }
		mustJSON(t, request("POST", "/api/v1/dm", reader.AccessToken, dmRequest, 200), &opened)
		var dms struct{ Items []struct{ Peer appearance } }
		mustJSON(t, request("GET", "/api/v1/dm", reader.AccessToken, nil, 200), &dms)
		if opened.Peer != want || len(dms.Items) != 1 || dms.Items[0].Peer != want {
			t.Fatalf("DMs disagree with profile %+v", want)
		}
	}
	check(appearance{CallCard: "glass"})
	image := uploadCardFixture(t, author.AccessToken, "image/png")
	other := uploadCardFixture(t, reader.AccessToken, "image/png")
	invalid := uploadCardFixture(t, author.AccessToken, "text/plain")
	for _, id := range []string{other, invalid} {
		request("PUT", self, author.AccessToken, map[string]string{"callCard": "custom", "callCardMediaId": id, "profileTheme": "#ffffff,#ffffff"}, 404)
	}
	request("PUT", self, author.AccessToken, map[string]string{"callCard": "custom"}, 400)
	request("PUT", self, author.AccessToken, map[string]string{"callCard": "banner", "callCardMediaId": image}, 400)
	check(appearance{CallCard: "glass"})
	request("GET", "/api/v1/media/"+image, reader.AccessToken, nil, 404)
	request("PUT", self, author.AccessToken, map[string]string{"callCard": "custom", "callCardMediaId": image}, 200)
	request("PUT", self, author.AccessToken, map[string]string{"bio": "An older client edits the bio"}, 200)
	check(appearance{CallCard: "custom", CallCardMediaID: image})
	request("GET", "/api/v1/media/"+image, reader.AccessToken, nil, 200)
	request("PUT", self, author.AccessToken, map[string]string{"callCard": "#aAbBCc,#010203"}, 200)
	check(appearance{CallCard: "#aabbcc,#010203"})
	request("GET", "/api/v1/media/"+image, reader.AccessToken, nil, 404)
	request("PUT", self, author.AccessToken, map[string]string{"callCard": "banner"}, 200)
	request("PUT", self+"/banner", author.AccessToken, map[string]string{"mediaId": image}, 200)
	check(appearance{CallCard: "banner", BannerMediaID: image})
	request("DELETE", self+"/banner", author.AccessToken, nil, 200)
	check(appearance{CallCard: "banner"})
	request("PUT", self, author.AccessToken, map[string]string{"callCard": ""}, 200)
	check(appearance{CallCard: "glass"})

	for _, event := range [][3]string{{"custom", image, ""}, {"banner", "", image}, {"glass", "", ""}} {
		var recipients int
		if err := dbPool.QueryRow(context.Background(),
			`select count(distinct coalesce(workspace_id, user_id)) from realtime_events
			 where event_type = 'user.updated' and payload->>'userId' = $1
			   and payload->>'callCard' = $4 and payload->>'callCardMediaId' = $5 and payload->>'bannerMediaId' = $6
			   and (workspace_id = $2::uuid or user_id = $3::uuid or user_id = $1::uuid)`,
			author.User.ID, workspaceID, reader.User.ID, event[0], event[1], event[2],
		).Scan(&recipients); err != nil {
			t.Fatal(err)
		}
		if recipients != 3 {
			t.Fatalf("event %+v reached %d of 3 recipients", event, recipients)
		}
	}
}
