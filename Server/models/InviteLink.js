const mongoose = require('mongoose');

const INVITE_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

const inviteLinkSchema = new mongoose.Schema({
  code: {
    type: String,
    required: true,
    unique: true
  },
  createdBy: {
    type: String,
    required: true
  },
  isRedeemed: {
    type: Boolean,
    default: false
  },
  redeemedBy: {
    type: String,
    default: null
  },
  createdAt: {
    type: Date,
    default: Date.now,
    // MongoDB's TTL monitor deletes expired links only periodically, so redemption also checks the age.
    expires: INVITE_LIFETIME_SECONDS
  }
});

inviteLinkSchema.statics.INVITE_LIFETIME_SECONDS = INVITE_LIFETIME_SECONDS;

module.exports = mongoose.model('InviteLink', inviteLinkSchema);