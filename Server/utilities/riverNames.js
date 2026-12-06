const LOCATION_WORD = String.raw`(?:NEAR|NR|ABOVE|ABV|AB|BELOW|BLW|BL|AT|IN|UPSTREAM|DOWNSTREAM|(?:NORTH|SOUTH)?(?:NORTH|SOUTH|EAST|WEST)\s+OF|[NSEW]\.?\s+OF)`;
const DISTANCE = String.raw`(?:\d+(?:\.\d+)?\s*(?:KMS?|MILES?|MI|M)\b\.?\s+)`;
const LOCATION_PATTERN = new RegExp(String.raw`^(.*?)(?:\s+${DISTANCE}?${LOCATION_WORD}\b|(?<=\))\s+(?:A|AU|AUX)\b)`, 'i');

function splitStationName(stationName) {
  const name = String(stationName || '').trim();
  const match = name.match(LOCATION_PATTERN);
  const riverName = match?.[1].trim();
  return riverName ? { riverName, section: name.slice(match[1].length).trim() } : { riverName: name, section: '' };
}

module.exports = { splitStationName };
