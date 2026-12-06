const mongoose = require('mongoose');

const userVisitSchema = new mongoose.Schema({
  userId: { type: String, required: true, index: true },
  timestamp: { type: Date, default: Date.now, index: true },
  day: String
});
userVisitSchema.index({ userId: 1, day: 1 }, { unique: true, partialFilterExpression: { day: { $exists: true } } });

module.exports = mongoose.model('UserVisit', userVisitSchema);
