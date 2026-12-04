package music

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"testing"
	"time"
)

func TestOpusSeekAcrossOggPageBoundary(t *testing.T) {
	header := append([]byte("OpusHead"), []byte{1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0}...)
	tags := []byte("OpusTags")
	continued := append([]byte{0xf8}, bytes.Repeat([]byte{0x11}, 259)...)
	next := []byte{0xf8, 0x22}
	var ogg bytes.Buffer
	writePage := func(flags byte, sequence uint32, lacing []byte, body []byte) {
		var page [27]byte
		copy(page[:4], "OggS")
		page[5], page[26] = flags, byte(len(lacing))
		binary.LittleEndian.PutUint32(page[14:18], 1)
		binary.LittleEndian.PutUint32(page[18:22], sequence)
		ogg.Write(page[:])
		ogg.Write(lacing)
		ogg.Write(body)
	}
	writePage(2, 0, []byte{byte(len(header))}, header)
	writePage(0, 1, []byte{byte(len(tags)), 255}, append(tags, continued[:255]...))
	writePage(1|4, 2, []byte{5, byte(len(next))}, append(continued[255:], next...))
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
