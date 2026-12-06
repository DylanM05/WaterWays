const crypto = require('crypto');
const InviteLink = require('../models/InviteLink');
const LifetimePremium = require('../models/LifetimePremium');
const { handle } = require('../utilities/cache');

const INVITE_CODE = /^[0-9a-f]{12}$/i;

exports.generateInviteLink = handle('Failed to generate invite link', async (req, res) => {
  const code = crypto.randomBytes(6).toString('hex');
  const inviteLink = await InviteLink.create({ code, createdBy: req.userId });
  return res.json({ success: true, inviteLinks: [inviteLink], inviteLink: `${process.env.FRONTEND_URL}/redeem?code=${code}` });
});

exports.listInviteLinks = handle('Failed to list invite links', async (req, res) =>
  res.json({ success: true, inviteLinks: await InviteLink.find({ createdBy: req.userId }).lean() })
);

exports.redeemInviteLink = handle('Failed to redeem invite link', async (req, res) => {
  const userId = req.userId;
  const { code } = req.body || {};
  if (typeof code !== 'string' || !INVITE_CODE.test(code)) return res.status(400).json({ error: 'Invalid invite code format' });
  if (await LifetimePremium.exists({ userId })) return res.status(400).json({ error: 'You already have lifetime premium access' });

  const cutoff = new Date(Date.now() - InviteLink.INVITE_LIFETIME_SECONDS * 1000);
  const inviteLink = await InviteLink.findOneAndUpdate(
    { code, isRedeemed: false, createdAt: { $gt: cutoff } },
    { $set: { isRedeemed: true, redeemedBy: userId } },
    { new: true }
  );
  if (!inviteLink) return res.status(404).json({ error: 'Invalid or already used invite code' });
  try {
    await LifetimePremium.create({ userId, grantedBy: inviteLink.createdBy, inviteCode: code });
  } catch (error) {
    await InviteLink.updateOne({ code, redeemedBy: userId }, { $set: { isRedeemed: false, redeemedBy: null } });
    throw error;
  }
  return res.json({ success: true, message: 'Congratulations! You now have lifetime premium access!' });
});
