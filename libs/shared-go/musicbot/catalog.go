// Package musicbot defines the shared catalog and playback contracts.
package musicbot

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	Local             = "local"
	Remote            = "remote"
	maxCatalogEntries = 10000
	maxAudioBytes     = 256 << 20
	remoteReadIdle    = 30 * time.Second
	localManifest     = ".rucord-music.json"
	CacheIndex        = ".cirvo-online-cache"
)

// MaxPositionMS is the largest millisecond offset representable by time.Duration.
const MaxPositionMS = int64(1<<63-1) / int64(time.Millisecond)

type Contributor struct {
	ID          string `json:"id"`
	DisplayName string `json:"displayName"`
}

// CachePolicy is internal SFU metadata, never accepted from a player.
type CachePolicy struct {
	Save        bool
	Contributor string
}

type Track struct {
	Artwork     string       `json:"artwork,omitempty"`
	CoverPath   string       `json:"-"`
	DurationMS  int64        `json:"durationMs,omitempty"`
	EntryID     string       `json:"entryId,omitempty"`
	ID          string       `json:"id"`
	Title       string       `json:"title"`
	Artist      string       `json:"artist,omitempty"`
	AddedAt     *time.Time   `json:"addedAt,omitempty"`
	AddedBy     *Contributor `json:"addedBy,omitempty"`
	Source      string       `json:"source"`
	Location    string       `json:"-"`
	MediaPath   string       `json:"-"`
	Managed     *ManagedItem `json:"-"`
	CachePolicy *CachePolicy `json:"-"`
	CanDelete   bool         `json:"canDelete,omitempty"`
	Provider    string       `json:"provider,omitempty"`
	SourcePage  string       `json:"sourcePage,omitempty"`
	License     string       `json:"license,omitempty"`
}

type CatalogSearch struct {
	Tracks           []Track
	AudioUnavailable bool
}

// IsSearchCatalog identifies the optional sidecar fixed by the deployment.
// Admin-provided URLs can never expand the internal HTTP origin.
func IsSearchCatalog(endpoint string) bool {
	return endpoint != "" && endpoint == os.Getenv("CIRVO_MUSIC_CATALOG_INTERNAL_URL")
}

// LibraryBytes counts regular files, including artwork, in the selected library.
func LibraryBytes(ctx context.Context, rootDir, folder string) (int64, error) {
	if rootDir == "" {
		return 0, nil
	}
	root, err := os.OpenRoot(rootDir)
	if err != nil {
		return 0, err
	}
	defer root.Close()
	if folder == "" {
		folder = "."
	} else if !validLocation(folder) || !inspectPath(root, folder, true) {
		return 0, errors.New("music library folder is unavailable")
	}
	var size int64
	err = fs.WalkDir(root.FS(), folder, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if d.Type().IsRegular() {
			info, err := d.Info()
			if err != nil {
				return err
			}
			size += info.Size()
		}
		return nil
	})
	return size, err
}

func ListLocal(rootDir, folder string) ([]Track, error) {
	if rootDir == "" {
		return nil, nil
	}
	root, err := os.OpenRoot(rootDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer root.Close()
	start := "."
	if folder != "" {
		if !validLocation(folder) || !inspectPath(root, folder, true) {
			return nil, errors.New("music library folder is unavailable")
		}
		start = folder
	}
	var tracks []Track
	metadata := localMetadata(root)
	visited := 0
	err = fs.WalkDir(root.FS(), start, func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() && entry.Name() == CacheIndex {
			return fs.SkipDir
		}
		visited++
		if visited > maxCatalogEntries {
			return fs.SkipAll
		}
		if !entry.Type().IsRegular() || !validLocation(name) || !opusExtension(name) {
			return nil
		}
		title := strings.TrimSuffix(path.Base(name), path.Ext(name))
		if imported, ok := metadata[name]; ok {
			title = imported.Title
		}
		if validTitle(title) {
			track := newTrack(Local, name, title)
			track.Artist = metadata[name].Artist
			track.DurationMS = metadata[name].DurationMS
			readOnlineAttribution(root, &track)
			for _, cover := range []string{path.Join(path.Dir(name), "cover.webp"), name + ".webp"} {
				if info, err := root.Lstat(cover); err == nil && info.Mode().IsRegular() && info.Size() > 0 && info.Size() <= 128<<10 {
					digest := sha256.Sum256([]byte(cover))
					track.Artwork = "library:" + hex.EncodeToString(digest[:])
					track.CoverPath = cover
					break
				}
			}
			tracks = append(tracks, track)
		}
		return nil
	})
	return tracks, err
}

type localDisplay struct {
	Title      string
	Artist     string
	DurationMS int64
}

func localMetadata(root *os.Root) map[string]localDisplay {
	file, err := root.Open(localManifest)
	if err != nil {
		return nil
	}
	defer file.Close()
	var manifest struct {
		Items []struct {
			Path       string `json:"path"`
			Title      string `json:"title"`
			Artist     string `json:"artist"`
			DurationMS int64  `json:"durationMs"`
		} `json:"items"`
	}
	if err := json.NewDecoder(io.LimitReader(file, 4<<20)).Decode(&manifest); err != nil || len(manifest.Items) > maxCatalogEntries {
		return nil
	}
	names := make(map[string]localDisplay, len(manifest.Items))
	for _, entry := range manifest.Items {
		name := strings.TrimSpace(entry.Title)
		if artist := strings.TrimSpace(entry.Artist); artist != "" && name != "" {
			name = artist + " — " + name
		}
		if validLocation(entry.Path) && validTitle(name) {
			var duration int64
			if entry.DurationMS > 0 && entry.DurationMS <= MaxPositionMS {
				duration = entry.DurationMS
			}
			names[entry.Path] = localDisplay{name, strings.TrimSpace(entry.Artist), duration}
		}
	}
	return names
}

func ListRemote(ctx context.Context, endpoint, query string) ([]Track, error) {
	result, err := SearchRemote(ctx, endpoint, query)
	return result.Tracks, err
}

func SearchRemote(ctx context.Context, endpoint, query string) (CatalogSearch, error) {
	if endpoint == "" {
		return CatalogSearch{}, nil
	}
	catalog, err := parseCatalogURL(endpoint)
	if err != nil {
		return CatalogSearch{}, err
	}
	dynamic := IsSearchCatalog(endpoint)
	if dynamic {
		if query == "" {
			return CatalogSearch{}, nil
		}
		catalog.RawQuery = url.Values{"query": {query}}.Encode()
	}
	resp, err := openRemote(ctx, catalog, 4*time.Second)
	if err != nil {
		return CatalogSearch{}, err
	}
	defer resp.Body.Close()
	var manifest struct {
		Items []struct {
			Path       string `json:"path"`
			Artwork    string `json:"artwork"`
			Artist     string `json:"artist"`
			DurationMS int64  `json:"durationMs"`
			Title      string `json:"title"`
			SourcePage string `json:"sourcePage"`
			License    string `json:"license"`
		} `json:"items"`
		AudioUnavailable bool `json:"audioUnavailable"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&manifest); err != nil {
		return CatalogSearch{}, err
	}
	if len(manifest.Items) > maxCatalogEntries {
		return CatalogSearch{}, errors.New("music catalog is too large")
	}
	tracks := make([]Track, 0, len(manifest.Items))
	seen := make(map[string]bool)
	for _, entry := range manifest.Items {
		if !validLocation(entry.Path) || !opusExtension(entry.Path) || !validTitle(entry.Title) || seen[entry.Path] {
			continue
		}
		seen[entry.Path] = true
		track := newTrack(Remote, entry.Path, entry.Title)
		if validTitle(entry.Artist) {
			track.Artist = strings.TrimSpace(entry.Artist)
		}
		if dynamic {
			track.Provider = onlineProvider(entry.Path, entry.SourcePage)
			if track.Provider == "" {
				continue
			}
			track.SourcePage = entry.SourcePage
			if validThumbnail(track.Provider, entry.Artwork) {
				track.Artwork = "video:" + strings.Replace(strings.TrimSuffix(track.Location, ".opus"), "/", ":", 1)
			}
			if entry.DurationMS > 0 && entry.DurationMS <= MaxPositionMS {
				track.DurationMS = entry.DurationMS
			}
			track.License = entry.License
		}
		tracks = append(tracks, track)
	}
	result := CatalogSearch{Tracks: tracks}
	if dynamic {
		result.AudioUnavailable = manifest.AudioUnavailable
	}
	return result, nil
}

func Open(ctx context.Context, rootDir, endpoint string, track Track) (io.ReadCloser, error) {
	if !validLocation(track.Location) || !opusExtension(track.Location) {
		return nil, errors.New("unsupported music location")
	}
	switch track.Source {
	case Local:
		if rootDir == "" {
			return nil, errors.New("music library is unavailable")
		}
		root, err := os.OpenRoot(rootDir)
		if err != nil {
			return nil, err
		}
		defer root.Close()
		if !inspectPath(root, track.Location, false) {
			return nil, errors.New("unsupported music file path")
		}
		file, err := root.Open(filepath.FromSlash(track.Location))
		if err != nil {
			return nil, err
		}
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() || info.Size() > maxAudioBytes {
			_ = file.Close()
			return nil, errors.New("unsupported music file")
		}
		return audioReader{Reader: &boundedAudio{ctx: ctx, reader: file, remaining: maxAudioBytes}, Closer: file}, nil
	case Remote:
		catalog, err := parseCatalogURL(endpoint)
		if err != nil {
			return nil, err
		}
		if IsSearchCatalog(endpoint) && !supportedOnlineMedia(track.Location) {
			return nil, errors.New("unsupported online recording ID")
		}
		catalog.Path = path.Join(path.Dir(catalog.Path), track.Location)
		catalog.RawPath = ""
		headerWindow := 30 * time.Second
		var policy *CachePolicy
		if IsSearchCatalog(endpoint) {
			// The private catalog can fetch and encode a recording before sending headers.
			headerWindow = 8 * time.Minute
			policy = track.CachePolicy
		}
		streamCtx, cancel := context.WithCancel(ctx)
		startup := time.AfterFunc(headerWindow, cancel)
		resp, err := openRemoteAudio(streamCtx, catalog, 0, policy)
		startup.Stop()
		if err != nil {
			cancel()
			return nil, err
		}
		body := &remoteAudio{ReadCloser: resp.Body, cancel: cancel, idle: remoteReadIdle}
		mediaType, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
		if (mediaType != "audio/ogg" && mediaType != "application/ogg" && mediaType != "audio/opus") || resp.ContentLength > maxAudioBytes {
			_ = body.Close()
			return nil, errors.New("unsupported music media")
		}
		return audioReader{Reader: &boundedAudio{ctx: streamCtx, reader: body, remaining: maxAudioBytes}, Closer: body}, nil
	default:
		return nil, errors.New("unknown music source")
	}
}

// ListFolders lets the instance owner choose among directories inside the
// configured media root. Directory symlinks and absolute paths are omitted.
func ListFolders(rootDir string) ([]string, error) {
	out := make([]string, 0)
	if rootDir == "" {
		return out, nil
	}
	root, err := os.OpenRoot(rootDir)
	if errors.Is(err, os.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	defer root.Close()
	visited := 0
	err = fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		visited++
		if visited > maxCatalogEntries || len(out) >= 500 {
			return fs.SkipAll
		}
		if name == "." {
			out = append(out, "")
		} else if entry.IsDir() {
			if entry.Name() == CacheIndex || !validLocation(name) {
				return fs.SkipDir
			}
			out = append(out, name)
		}
		return nil
	})
	return out, err
}

func ValidFolder(rootDir, folder string) bool {
	if folder == "" {
		return true
	}
	if rootDir == "" || !validLocation(folder) || strings.Contains("/"+folder+"/", "/"+CacheIndex+"/") {
		return false
	}
	root, err := os.OpenRoot(rootDir)
	if err != nil {
		return false
	}
	defer root.Close()
	return inspectPath(root, folder, true)
}

func inspectPath(root *os.Root, name string, directory bool) bool {
	parts := strings.Split(name, "/")
	for i := range parts {
		prefix := filepath.FromSlash(strings.Join(parts[:i+1], "/"))
		info, err := root.Lstat(prefix)
		if err != nil {
			return false
		}
		if i < len(parts)-1 || directory {
			if !info.IsDir() {
				return false
			}
		} else if !info.Mode().IsRegular() {
			return false
		}
	}
	return true
}
func parseCatalogURL(endpoint string) (*url.URL, error) {
	u, err := url.Parse(endpoint)
	if err != nil || u.Hostname() == "" || (u.Scheme != "https" && !(u.Scheme == "http" && IsSearchCatalog(endpoint))) || u.User != nil ||
		u.Fragment != "" || u.RawQuery != "" || u.ForceQuery {
		return nil, errors.New("music catalog requires HTTPS")
	}
	return u, nil
}

func commonsMediaPath(location string) bool {
	if !strings.HasPrefix(location, "commons/") || !strings.HasSuffix(location, ".opus") {
		return false
	}
	id := strings.TrimSuffix(strings.TrimPrefix(location, "commons/"), ".opus")
	return len(id) > 0 && len(id) <= 16 && strings.IndexFunc(id, func(r rune) bool { return r < '0' || r > '9' }) < 0
}

func commonsSourcePage(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.Hostname() == "commons.wikimedia.org" && u.User == nil &&
		(u.Port() == "" || u.Port() == "443") && strings.HasPrefix(u.Path, "/wiki/File:") && len(raw) <= 2048
}

func openRemote(ctx context.Context, target *url.URL, timeout time.Duration) (*http.Response, error) {
	return openRemoteAudio(ctx, target, timeout, nil)
}

// Never forward the private cache policy or music aliases to a network proxy.
var sidecarTransport = &http.Transport{DisableKeepAlives: true}

func openRemoteAudio(ctx context.Context, target *url.URL, timeout time.Duration, policy *CachePolicy) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return nil, err
	}
	if policy != nil {
		if policy.Save {
			req.Header.Set("X-Cirvo-Cache", "save")
			if id, err := uuid.Parse(policy.Contributor); err == nil && id != uuid.Nil {
				req.Header.Set("X-Cirvo-Contributor", id.String())
			}
		} else {
			// Old sidecars reject queries on media paths. Fail closed if
			// an operator disables storage before upgrading the sidecar.
			req.URL.RawQuery = "temporary=1"
		}
	}
	client := http.Client{
		Timeout:       timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	if policy != nil {
		client.Transport = sidecarTransport
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		return nil, errors.New("music provider returned an error")
	}
	return resp, nil
}

func validLocation(name string) bool {
	return fs.ValidPath(name) && name != "." && len(name) <= 1024 && !strings.ContainsAny(name, "\\:?%#\x00")
}

func opusExtension(name string) bool {
	ext := strings.ToLower(path.Ext(name))
	return ext == ".opus" || ext == ".ogg"
}

func validTitle(title string) bool {
	return strings.TrimSpace(title) != "" && utf8.ValidString(title) && len(title) <= 240
}

func newTrack(source, location, title string) Track {
	hash := sha256.Sum256([]byte(source + "\x00" + location))
	return Track{ID: hex.EncodeToString(hash[:]), Title: strings.TrimSpace(title), Source: source, Location: location}
}

type audioReader struct {
	io.Reader
	io.Closer
}

var errAudioLimit = errors.New("music media exceeds byte limit")

type boundedAudio struct {
	ctx       context.Context
	reader    io.Reader
	remaining int64
}

func (r *boundedAudio) Read(buffer []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	if len(buffer) == 0 {
		return 0, nil
	}
	if r.remaining == 0 {
		n, err := r.reader.Read(buffer[:1])
		if n != 0 {
			return 0, errAudioLimit
		}
		return 0, err
	}
	n, err := r.reader.Read(buffer[:min(int64(len(buffer)), r.remaining)])
	r.remaining -= int64(n)
	return n, err
}

type remoteAudio struct {
	io.ReadCloser
	cancel context.CancelFunc
	idle   time.Duration
}

func (r *remoteAudio) Read(buffer []byte) (int, error) {
	// Pause the watchdog between reads because the SFU paces packets in real time.
	timer := time.AfterFunc(r.idle, r.cancel)
	n, err := r.ReadCloser.Read(buffer)
	if !timer.Stop() {
		return n, context.DeadlineExceeded
	}
	return n, err
}

func (r *remoteAudio) Close() error {
	r.cancel()
	return r.ReadCloser.Close()
}
