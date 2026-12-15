package musicbot

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
)

type ManagedItem struct {
	Key, Fingerprint string
	Contributor      uuid.UUID
}

func ValidControlSocket(socket string) bool {
	return filepath.IsAbs(socket) && filepath.Base(filepath.Dir(socket)) == CacheIndex &&
		filepath.Base(socket) == "control.sock"
}

// CacheAvailable reports whether the optional sidecar mounted its control
// socket. The player independently verifies a live response before mutations.
func CacheAvailable() bool {
	socket := os.Getenv("CIRVO_MUSIC_CONTROL_SOCKET")
	if !ValidControlSocket(socket) {
		return false
	}
	info, err := os.Lstat(socket)
	return err == nil && info.Mode()&os.ModeSocket != 0
}

// ManagedRecording matches an attributed local track with the private cache
// index. The selected library and the cache are separate read-only mounts.
// Matching a title, an extension or even a provider ID alone is insufficient.
func ManagedRecording(libraryDir, cacheDir string, track Track) (key, fingerprint string, ok bool) {
	check := []Track{track}
	AttachCache(libraryDir, cacheDir, check)
	if item := check[0].Managed; item != nil {
		return item.Key, item.Fingerprint, true
	}
	return "", "", false
}

// AttachCache runs once per catalog refresh. Author names and write access
// depend on the caller and must never be attached to these shared records.
func AttachCache(libraryDir, cacheDir string, tracks []Track) {
	for i := range tracks {
		tracks[i].Managed = nil
		tracks[i].AddedAt = nil
	}
	if len(tracks) == 0 {
		return
	}
	library, err := os.OpenRoot(libraryDir)
	if err != nil {
		return
	}
	defer library.Close()
	cache, err := os.OpenRoot(cacheDir)
	if err != nil {
		return
	}
	defer cache.Close()
	for i := range tracks {
		attachRecord(library, cache, &tracks[i])
	}
}

func attachRecord(library, cache *os.Root, track *Track) {
	if track.Source != Local || !validLocation(track.Location) ||
		!strings.HasSuffix(track.Location, ".opus") || onlineProvider(track.MediaPath, track.SourcePage) == "" {
		return
	}
	key := strings.ReplaceAll(strings.TrimSuffix(track.MediaPath, ".opus"), "/", "-")
	index := CacheIndex + "/" + key + ".json"
	if !inspectPath(cache, index, false) || !inspectPath(library, track.Location, false) {
		return
	}
	file, err := cache.Open(index)
	if err != nil {
		return
	}
	defer file.Close()
	var entry struct {
		Path        string     `json:"path"`
		Audio       *[2]int64  `json:"audio"`
		Metadata    *[2]int64  `json:"metadata"`
		AddedAt     *time.Time `json:"addedAt"`
		Contributor uuid.UUID  `json:"contributor"`
	}
	if json.NewDecoder(io.LimitReader(file, 4096)).Decode(&entry) != nil ||
		!validLocation(entry.Path) || !inspectPath(cache, entry.Path, false) {
		return
	}
	actual, err := library.Lstat(track.Location)
	if err != nil {
		return
	}
	cached, err := cache.Lstat(entry.Path)
	if err != nil || !os.SameFile(actual, cached) ||
		(entry.Audio != nil && *entry.Audio != [2]int64{actual.Size(), actual.ModTime().UnixNano()}) {
		return
	}
	meta, err := cache.Lstat(entry.Path + ".cirvo.json")
	if err != nil || !meta.Mode().IsRegular() || actual.ModTime().After(meta.ModTime()) ||
		(entry.Metadata != nil && *entry.Metadata != [2]int64{meta.Size(), meta.ModTime().UnixNano()}) {
		return
	}
	indexInfo, err := file.Stat()
	if err != nil || meta.ModTime().After(indexInfo.ModTime()) {
		return
	}
	hash := sha256.Sum256([]byte(entry.Path))
	track.Managed = &ManagedItem{Key: key, Fingerprint: hex.EncodeToString(hash[:]), Contributor: entry.Contributor}
	track.AddedAt = entry.AddedAt
}
