package music

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/NotReptile/Cirvo/libs/shared-go/musicbot"
	"github.com/pion/rtp"
)

func writeOggPage(t *testing.T, w io.Writer, flags byte, sequence uint32, lacing []byte, body []byte) {
	t.Helper()
	var page [27]byte
	copy(page[:4], "OggS")
	page[5], page[26] = flags, byte(len(lacing))
	binary.LittleEndian.PutUint32(page[14:18], 1)
	binary.LittleEndian.PutUint32(page[18:22], sequence)
	for _, part := range [][]byte{page[:], lacing, body} {
		if _, err := w.Write(part); err != nil {
			t.Fatal(err)
		}
	}
}

func TestOpusSeekAcrossOggPageBoundary(t *testing.T) {
	header := append([]byte("OpusHead"), []byte{1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0}...)
	tags := []byte("OpusTags")
	continued := append([]byte{0xf8}, bytes.Repeat([]byte{0x11}, 259)...)
	next := []byte{0xf8, 0x22}
	var ogg bytes.Buffer
	writeOggPage(t, &ogg, 2, 0, []byte{byte(len(header))}, header)
	writeOggPage(t, &ogg, 0, 1, []byte{byte(len(tags)), 255}, append(tags, continued[:255]...))
	writeOggPage(t, &ogg, 1|4, 2, []byte{5, byte(len(next))}, append(continued[255:], next...))
	stream, err := newOpusStream(&ogg)
	if err != nil {
		t.Fatal(err)
	}
	packet, offset, err := stream.seek(24 * time.Millisecond)
	if err != nil || !bytes.Equal(packet, next) || offset != 20*time.Millisecond {
		t.Fatalf("packet %v, actual offset %v, err %v", packet, offset, err)
	}
	if _, err := stream.packet(); !errors.Is(err, io.EOF) {
		t.Fatalf("next packet error is %v, want EOF", err)
	}
}

func TestSeekAndPlayHourLongOpus(t *testing.T) {
	const filename = "hour.opus"
	const framesPerPage = 200
	const pages = 900 // 180,000 packets of 20 ms each.
	const frameSize = 200

	dir := t.TempDir()
	file, err := os.Create(filepath.Join(dir, filename))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = file.Close() })
	writer := bufio.NewWriterSize(file, 64<<10)
	header := append([]byte("OpusHead"), []byte{1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0}...)
	writeOggPage(t, writer, 2, 0, []byte{byte(len(header))}, header)
	writeOggPage(t, writer, 0, 1, []byte{8}, []byte("OpusTags"))
	frame := make([]byte, frameSize)
	frame[0] = 0xf8
	lacing := bytes.Repeat([]byte{frameSize}, framesPerPage)
	body := bytes.Repeat(frame, framesPerPage)
	for page := uint32(0); page < pages; page++ {
		var flags byte
		if page == pages-1 {
			flags = 4 // End of stream.
		}
		writeOggPage(t, writer, flags, page+2, lacing, body)
	}
	if err := writer.Flush(); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/commons/123.opus" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "audio/ogg")
		http.ServeFile(w, r, filepath.Join(dir, filename))
	}))
	defer server.Close()
	endpoint := server.URL + "/catalog.json"
	t.Setenv("CIRVO_MUSIC_CATALOG_INTERNAL_URL", endpoint)
	for _, track := range []musicbot.Track{
		{Source: musicbot.Local, Location: filename},
		{Source: musicbot.Remote, Location: "commons/123.opus"},
	} {
		t.Run(track.Source, func(t *testing.T) {
			ctx := t.Context()
			audio, err := musicbot.Open(ctx, dir, endpoint, track)
			if err != nil {
				t.Fatal(err)
			}
			defer audio.Close()
			stream, err := newOpusStream(bufio.NewReaderSize(audio, 64<<10))
			if err != nil {
				t.Fatal(err)
			}
			lastThreeFrames := time.Hour - 60*time.Millisecond
			packet, offset, err := stream.seek(lastThreeFrames)
			if err != nil || offset != lastThreeFrames {
				t.Fatalf("seek offset = %v, error = %v", offset, err)
			}
			var sent int
			var progress atomic.Int64
			err = streamOpus(ctx, stream, packet, offset, &progress, func(packet *rtp.Packet) error {
				if !bytes.Equal(packet.Payload, frame) {
					t.Error("wrong Opus payload")
				}
				sent++
				return nil
			})
			if err != nil || sent != 3 || progress.Load() != time.Hour.Milliseconds() {
				t.Fatalf("sent = %d, position = %d, error = %v", sent, progress.Load(), err)
			}
		})
	}
}
