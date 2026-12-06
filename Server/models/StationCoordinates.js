const mongoose = require('mongoose');

const stationCoordinatesSchema = new mongoose.Schema({
  stationName: String,
  station_id: { type: String, index: true },
  province: { type: String, index: true },
  latitude: String,
  longitude: String,
  realtime: Boolean,
  catalogueStatus: String
});

module.exports = mongoose.model('StationCoordinates', stationCoordinatesSchema);
