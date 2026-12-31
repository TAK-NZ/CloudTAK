package relay

// The parts of MISB ST 0601 ("UAS Datalink Local Set") that put a drone on the map. The web app
// reads the same set in app/src/components/util/video/klv.ts to draw video on the map.

import (
	"bytes"
	"math"
)

var misbKey = []byte{0x06, 0x0e, 0x2b, 0x34, 0x02, 0x0b, 0x01, 0x01, 0x0e, 0x01, 0x03, 0x01, 0x01, 0x00, 0x00, 0x00}

const (
	metresPerDegreeLat = 110950
	metresPerDegreeLon = 111320 // at the equator
	// maxConeMetres keeps a camera looking near the horizon from drawing a cone across the map
	maxConeMetres = 10000
)

// Drone is where the aircraft is and what its camera does, as far as the telemetry says. A field
// that is not in the telemetry is nil. The names are those of the CloudTAK drone route.
type Drone struct {
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
	// Metres above the WGS84 ellipsoid, or else above mean sea level
	AltitudeHAE *float64 `json:"altitudeHae,omitempty"`
	AltitudeMSL *float64 `json:"altitudeMsl,omitempty"`
	// Degrees from true north: where the camera looks
	Azimuth *float64 `json:"azimuth,omitempty"`
	// Degrees above the horizon, negative when the camera looks down
	Elevation *float64 `json:"elevation,omitempty"`
	FOV       *float64 `json:"fov,omitempty"`
	VFOV      *float64 `json:"vfov,omitempty"`
	// Metres over the ground to the middle of the picture
	Range *float64 `json:"range,omitempty"`
}

type items map[int][]byte

// berLength reads a BER length at data[at], and returns it with the index after it.
func berLength(data []byte, at int) (int, int, bool) {
	if at >= len(data) {
		return 0, 0, false
	}
	if data[at] < 0x80 {
		return int(data[at]), at + 1, true
	}
	n := int(data[at] & 0x7f)
	if n == 0 || n > 3 || at+1+n > len(data) {
		return 0, 0, false
	}
	length := 0
	for _, b := range data[at+1 : at+1+n] {
		length = length<<8 | int(b)
	}
	return length, at + 1 + n, true
}

// localSet returns the items of the first intact local set in data, by tag.
func localSet(data []byte) (items, bool) {
	start := bytes.Index(data, misbKey)
	if start < 0 {
		return nil, false
	}
	length, body, ok := berLength(data, start+len(misbKey))
	end := body + length
	if !ok || end > len(data) || end-body < 4 {
		return nil, false
	}
	// every set ends with tag 1, a 16 bit running sum of the bytes before its value
	if data[end-4] != 1 || data[end-3] != 2 {
		return nil, false
	}
	var sum uint16
	for i := start; i < end-2; i++ {
		sum += uint16(data[i]) << (8 * ((i - start + 1) % 2))
	}
	if sum != uint16(data[end-2])<<8|uint16(data[end-1]) {
		return nil, false
	}

	set := items{}
	for at := body; at < end; {
		tag := 0
		for {
			b := data[at]
			at++
			tag = tag<<7 | int(b&0x7f)
			if b&0x80 == 0 || at >= end {
				break
			}
		}
		size, value, ok := berLength(data[:end], at)
		if !ok || value+size > end {
			return nil, false
		}
		set[tag] = data[value : value+size]
		at = value + size
	}
	return set, true
}

func unsigned(value []byte) (uint64, bool) {
	if len(value) == 0 || len(value) > 4 {
		return 0, false
	}
	var n uint64
	for _, b := range value {
		n = n<<8 | uint64(b)
	}
	return n, true
}

// scaled reads an unsigned item spread from low to high.
func (s items) scaled(tag int, low, high float64) *float64 {
	n, ok := unsigned(s[tag])
	if !ok {
		return nil
	}
	v := low + float64(n)*(high-low)/float64(uint64(1)<<(8*len(s[tag]))-1)
	return &v
}

// signed reads a two's complement item spread over plus and minus limit. The most negative number
// means "no value".
func (s items) signed(tag int, limit float64) *float64 {
	n, ok := unsigned(s[tag])
	if !ok {
		return nil
	}
	half := int64(1) << (8*len(s[tag]) - 1)
	number := int64(n)
	if number >= half {
		number -= half * 2
	}
	if number == -half {
		return nil
	}
	v := float64(number) * limit / float64(half-1)
	return &v
}

// position reads a latitude and longitude pair, rejecting the zero point drones send without a fix.
func (s items) position(latTag, lonTag int) (float64, float64, bool) {
	lat, lon := s.signed(latTag, 90), s.signed(lonTag, 180)
	if lat == nil || lon == nil || math.Abs(*lat) >= 90 || math.Abs(*lon) > 180 || (*lat == 0 && *lon == 0) {
		return 0, 0, false
	}
	return *lat, *lon, true
}

func wrap(degrees float64) *float64 {
	v := math.Mod(math.Mod(degrees, 360)+360, 360)
	return &v
}

// parseDrone reads a drone from a KLV packet, and returns nil when it has no position.
func parseDrone(data []byte) *Drone {
	set, ok := localSet(data)
	if !ok {
		return nil
	}
	lat, lon, ok := set.position(13, 14)
	if !ok {
		return nil
	}

	d := &Drone{
		Latitude:    lat,
		Longitude:   lon,
		AltitudeHAE: set.scaled(75, -900, 19000),
		AltitudeMSL: set.scaled(15, -900, 19000),
		FOV:         set.scaled(16, 0, 180),
		VFOV:        set.scaled(17, 0, 180),
		Elevation:   set.signed(19, 180),
	}

	if centreLat, centreLon, ok := set.position(23, 24); ok {
		// the line to the middle of the picture, which does not depend on how a feed defines its angles
		east := math.Remainder(centreLon-lon, 360) * metresPerDegreeLon * math.Cos(lat*math.Pi/180)
		north := (centreLat - lat) * metresPerDegreeLat
		ground := math.Hypot(east, north)
		if ground > 1 {
			d.Azimuth = wrap(math.Atan2(east, north) * 180 / math.Pi)
			reach := math.Min(ground, maxConeMetres)
			d.Range = &reach
		}
		if centreElevation := set.scaled(25, -900, 19000); centreElevation != nil && d.AltitudeMSL != nil {
			elevation := -math.Atan2(*d.AltitudeMSL-*centreElevation, ground) * 180 / math.Pi
			d.Elevation = &elevation
		}
	}
	// without a frame centre: the aircraft's heading and the camera's angle to it
	heading, relative := set.scaled(5, 0, 360), set.scaled(18, 0, 360)
	if d.Azimuth == nil && heading != nil && relative != nil {
		d.Azimuth = wrap(*heading + *relative)
	}
	if slant := set.scaled(21, 0, 5000000); d.Range == nil && slant != nil {
		reach := math.Min(*slant, maxConeMetres)
		d.Range = &reach
	}

	return d
}
