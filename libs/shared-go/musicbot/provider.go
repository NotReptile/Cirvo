package musicbot

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

func validThumbnail(provider, address string) bool {
	u, err := url.Parse(address)
	if err != nil || len(address) > 2048 || u.Scheme != "https" || u.User != nil || u.Port() != "" {
		return false
	}
	host := u.Hostname()
	return (provider == "YouTube" && host == "i.ytimg.com") ||
		(provider == "RUTUBE" && (strings.HasSuffix(host, ".rtbcdn.ru") || strings.HasSuffix(host, ".rutube.ru") || strings.HasSuffix(host, ".rutubelist.ru")))
}

func ReadCover(rootDir, name string) ([]byte, error) {
	root, err := os.OpenRoot(rootDir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	if !validLocation(name) || !inspectPath(root, name, false) {
		return nil, os.ErrNotExist
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return readWebP(f)
}

func ReadVideoCover(ctx context.Context, endpoint, key string) ([]byte, error) {
	location := strings.Replace(key, ":", "/", 1)
	if !IsSearchCatalog(endpoint) || !(youtubeMediaPath.MatchString(location+".opus") || rutubeMediaPath.MatchString(location+".opus")) {
		return nil, errors.New("invalid video cover")
	}
	u, err := parseCatalogURL(endpoint)
	if err != nil {
		return nil, err
	}
	u = u.JoinPath("../preview", location)
	resp, err := openRemote(ctx, u, 7*time.Second)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	return readWebP(resp.Body)
}

func readWebP(reader io.Reader) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(reader, (128<<10)+1))
	if err != nil || len(b) > 128<<10 || len(b) < 12 || string(b[:4]) != "RIFF" || string(b[8:12]) != "WEBP" {
		return nil, os.ErrInvalid
	}
	return b, nil
}

var (
	archiveMediaPath = regexp.MustCompile(`^archive/([A-Za-z0-9][A-Za-z0-9_.-]{0,79})/[a-f0-9]{64}\.opus$`)
	youtubeMediaPath = regexp.MustCompile(`^youtube/([A-Za-z0-9_-]{11})\.opus$`)
	rutubeMediaPath  = regexp.MustCompile(`^rutube/([0-9a-f]{32})\.opus$`)
)

func supportedOnlineMedia(location string) bool {
	return commonsMediaPath(location) || archiveMediaPath.MatchString(location) ||
		youtubeMediaPath.MatchString(location) || rutubeMediaPath.MatchString(location)
}

func onlineProvider(location, sourcePage string) string {
	if commonsMediaPath(location) && commonsSourcePage(sourcePage) {
		return "Wikimedia Commons"
	}
	match := archiveMediaPath.FindStringSubmatch(location)
	if len(match) == 2 && sourcePage == "https://archive.org/details/"+match[1] {
		return "Internet Archive"
	}
	match = youtubeMediaPath.FindStringSubmatch(location)
	if len(match) == 2 && sourcePage == "https://www.youtube.com/watch?v="+match[1] {
		return "YouTube"
	}
	match = rutubeMediaPath.FindStringSubmatch(location)
	if len(match) == 2 && sourcePage == "https://rutube.ru/video/"+match[1]+"/" {
		return "RUTUBE"
	}
	return ""
}

func readOnlineAttribution(root *os.Root, track *Track) {
	location := track.Location + ".cirvo.json"
	info, err := root.Lstat(location)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 4096 {
		return
	}
	file, err := root.Open(location)
	if err != nil {
		return
	}
	defer file.Close()
	var infoFile struct {
		DurationMS int64  `json:"durationMs"`
		Title      string `json:"title"`
		MediaPath  string `json:"mediaPath"`
		Artist     string `json:"artist"`
		SourcePage string `json:"sourcePage"`
		License    string `json:"license"`
	}
	if json.NewDecoder(io.LimitReader(file, 4096)).Decode(&infoFile) != nil {
		return
	}
	if infoFile.DurationMS > 0 && infoFile.DurationMS <= MaxPositionMS {
		track.DurationMS = infoFile.DurationMS
	}
	provider := onlineProvider(infoFile.MediaPath, infoFile.SourcePage)
	if provider == "" || !validTitle(infoFile.Title) || len(infoFile.License) > 160 {
		return
	}
	track.Title = infoFile.Title
	if validTitle(infoFile.Artist) {
		track.Artist = strings.TrimSpace(infoFile.Artist)
	}
	track.MediaPath = infoFile.MediaPath
	track.Provider = provider
	track.SourcePage = infoFile.SourcePage
	track.License = infoFile.License
}
