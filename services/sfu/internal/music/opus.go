package music

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"time"
)

// opusStream reads one Ogg logical stream. Opus packets can cross page
// boundaries, and a single page can contain multiple packets.
type opusStream struct {
	reader  io.Reader
	lacing  []byte
	page    []byte
	partial []byte
	serial  uint32
	seq     uint32
	started bool
	end     bool
}

func newOpusStream(r io.Reader) (*opusStream, error) {
	s := &opusStream{reader: r}
	head, err := s.packet()
	if err != nil {
		return nil, err
	}
	if len(head) != 19 || !bytes.Equal(head[:8], []byte("OpusHead")) ||
		head[8] != 1 || (head[9] != 1 && head[9] != 2) || head[18] != 0 {
		return nil, errors.New("music source is not mono or stereo Ogg Opus")
	}
	tags, err := s.packet()
	if err != nil {
		return nil, err
	}
	if !bytes.HasPrefix(tags, []byte("OpusTags")) {
		return nil, errors.New("missing Ogg Opus tags")
	}
	return s, nil
}

func (s *opusStream) packet() ([]byte, error) {
	for {
		if len(s.lacing) == 0 {
			if s.end {
				if len(s.partial) != 0 {
					return nil, io.ErrUnexpectedEOF
				}
				return nil, io.EOF
			}
			if err := s.nextPage(); err != nil {
				return nil, err
			}
		}
		for len(s.lacing) != 0 {
			size := int(s.lacing[0])
			s.lacing = s.lacing[1:]
			s.partial = append(s.partial, s.page[:size]...)
			s.page = s.page[size:]
			if len(s.partial) > 256<<10 {
				return nil, errors.New("oversized Ogg packet")
			}
			if size < 255 {
				packet := s.partial
				s.partial = nil
				return packet, nil
			}
		}
	}
}

func (s *opusStream) nextPage() error {
	var hdr [27]byte
	if _, err := io.ReadFull(s.reader, hdr[:]); err != nil {
		if errors.Is(err, io.EOF) {
			return io.ErrUnexpectedEOF
		}
		return err
	}
	flags := hdr[5]
	serial := binary.LittleEndian.Uint32(hdr[14:18])
	seq := binary.LittleEndian.Uint32(hdr[18:22])
	if string(hdr[:4]) != "OggS" || hdr[4] != 0 || flags&^byte(7) != 0 ||
		(!s.started && (flags&2 == 0 || seq != 0)) ||
		(s.started && (flags&2 != 0 || seq != s.seq+1 || serial != s.serial)) ||
		(flags&1 != 0) != (len(s.partial) != 0) {
		return errors.New("invalid or chained Ogg stream")
	}
	s.lacing = make([]byte, int(hdr[26]))
	if _, err := io.ReadFull(s.reader, s.lacing); err != nil {
		return err
	}
	var length int
	for _, size := range s.lacing {
		length += int(size)
	}
	s.page = make([]byte, length)
	if _, err := io.ReadFull(s.reader, s.page); err != nil {
		return err
	}
	s.started, s.serial, s.seq = true, serial, seq
	s.end = flags&4 != 0
	return nil
}

// Opus TOC values describe frame duration and count in a 48 kHz RTP clock.
func opusSamples(packet []byte) (uint32, error) {
	if len(packet) == 0 || len(packet) > 1200 {
		return 0, errors.New("unsupported Opus packet size")
	}
	config := packet[0] >> 3
	var frame uint32
	switch {
	case config >= 16:
		frame = 120 << (config & 3)
	case config >= 12:
		frame = 480 << (config & 1)
	case config&3 == 3:
		frame = 2880
	default:
		frame = 480 << (config & 3)
	}
	var count uint32 = 1
	switch packet[0] & 3 {
	case 1, 2:
		count = 2
	case 3:
		if len(packet) < 2 {
			return 0, errors.New("incomplete Opus frame count")
		}
		count = uint32(packet[1] & 63)
	}
	if count == 0 || frame*count > 5760 {
		return 0, errors.New("invalid Opus frame duration")
	}
	return frame * count, nil
}

func packetDuration(samples uint32) time.Duration {
	return time.Duration(samples) * time.Second / 48000
}

// seek returns the packet containing the target time and its actual offset.
// The source limits bound the work even when remote seeking is unavailable.
func (s *opusStream) seek(target time.Duration) ([]byte, time.Duration, error) {
	var position time.Duration
	for {
		packet, err := s.packet()
		if err != nil {
			return nil, position, err
		}
		samples, err := opusSamples(packet)
		if err != nil {
			return nil, position, err
		}
		next := position + packetDuration(samples)
		if next > target {
			return packet, position, nil
		}
		position = next
	}
}
