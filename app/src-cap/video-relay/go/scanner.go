package relay

const (
	tsPacket = 188
	tsSync   = 0x47

	streamTypePrivate  = 0x06 // asynchronous KLV, with a KLVA registration
	streamTypeMetadata = 0x15 // synchronous KLV
)

// scanner looks at a transport stream to tell whether it carries KLV, without changing it. It only
// reads tables that fit one TS packet, which the tables of a one programme stream do.
type scanner struct {
	pmtPID  int // 0 until the PAT has been seen
	klvPID  int // 0 when there is none
	klvType byte
	haveMap bool
	units   int // KLV PES packets started
}

func (s *scanner) telemetry() string {
	switch {
	case !s.haveMap:
		return "unknown"
	case s.klvPID == 0:
		return "none"
	case s.klvType == streamTypeMetadata:
		return "klv-sync"
	default:
		return "klv"
	}
}

func (s *scanner) scan(data []byte) {
	for ; len(data) >= tsPacket; data = data[tsPacket:] {
		p := data[:tsPacket]
		if p[0] != tsSync {
			return
		}
		start := p[1]&0x40 != 0
		pid := int(p[1]&0x1f)<<8 | int(p[2])

		if s.klvPID != 0 && pid == s.klvPID {
			if start {
				s.units++
			}
			continue
		}
		if !start || (pid != 0 && pid != s.pmtPID) {
			continue
		}

		section := sectionOf(p)
		if section == nil {
			continue
		}
		switch {
		case pid == 0 && section[0] == 0x00:
			s.readPAT(section)
		case pid == s.pmtPID && section[0] == 0x02:
			s.readPMT(section)
		}
	}
}

// sectionOf returns the table section that starts in a packet, without its CRC, or nil.
func sectionOf(p []byte) []byte {
	i := 4
	if p[3]&0x20 != 0 { // adaptation field
		i += 1 + int(p[4])
	}
	if i >= len(p) {
		return nil
	}
	i += 1 + int(p[i]) // pointer field
	if i+3 > len(p) {
		return nil
	}
	length := int(p[i+1]&0x0f)<<8 | int(p[i+2])
	end := i + 3 + length - 4
	if length < 4 || end > len(p) || end < i+8 {
		return nil
	}
	return p[i:end]
}

func (s *scanner) readPAT(section []byte) {
	for i := 8; i+4 <= len(section); i += 4 {
		program := int(section[i])<<8 | int(section[i+1])
		if program != 0 {
			s.pmtPID = int(section[i+2]&0x1f)<<8 | int(section[i+3])
			return
		}
	}
}

func (s *scanner) readPMT(section []byte) {
	if len(section) < 12 {
		return
	}
	i := 12 + (int(section[10]&0x0f)<<8 | int(section[11])) // past the programme descriptors

	pid, kind := 0, byte(0)
	for i+5 <= len(section) {
		streamType := section[i]
		elementary := int(section[i+1]&0x1f)<<8 | int(section[i+2])
		n := int(section[i+3]&0x0f)<<8 | int(section[i+4])
		i += 5
		if i+n > len(section) {
			return
		}
		if (streamType == streamTypePrivate || streamType == streamTypeMetadata) && namesKLV(section[i:i+n]) {
			pid, kind = elementary, streamType
		} else if streamType == streamTypeMetadata && pid == 0 {
			pid, kind = elementary, streamType
		}
		i += n
	}

	s.klvPID, s.klvType, s.haveMap = pid, kind, true
}

// namesKLV reports whether a registration (0x05) or metadata (0x26) descriptor names "KLVA".
func namesKLV(descriptors []byte) bool {
	for i := 0; i+2 <= len(descriptors); {
		tag, n := descriptors[i], int(descriptors[i+1])
		i += 2
		if i+n > len(descriptors) {
			return false
		}
		if tag == 0x05 || tag == 0x26 {
			body := descriptors[i : i+n]
			for j := 0; j+4 <= len(body); j++ {
				if string(body[j:j+4]) == "KLVA" {
					return true
				}
			}
		}
		i += n
	}
	return false
}
