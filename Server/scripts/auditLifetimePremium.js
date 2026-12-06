const Admin = require('../models/Admin');
const InviteLink = require('../models/InviteLink');
const LifetimePremium = require('../models/LifetimePremium');
const { runScript } = require('../utilities/database');

async function findNonAdminGrants() {
  const [adminDocs, grants, invites] = await Promise.all([
    Admin.find({ status: true }).select('userId').lean(),
    LifetimePremium.find().sort({ grantedAt: 1 }).lean(),
    InviteLink.find().sort({ createdAt: 1 }).lean()
  ]);
  const admins = new Set(adminDocs.map(a => a.userId));
  return {
    admins, grants, invites,
    suspiciousGrants: grants.filter(g => !admins.has(g.grantedBy)),
    suspiciousInvites: invites.filter(i => !admins.has(i.createdBy))
  };
}

if (require.main === module) {
  runScript(async () => {
    const { admins, grants, invites, suspiciousGrants, suspiciousInvites } = await findNonAdminGrants();
    console.log(`Admins: ${admins.size}. Lifetime grants: ${grants.length}. Invite links (unexpired): ${invites.length}.`);
    console.log(`\nLifetime grants not made by an admin: ${suspiciousGrants.length}`);
    for (const g of suspiciousGrants) {
      console.log(`  user ${g.userId}, granted by ${g.grantedBy}${g.grantedBy === g.userId ? ' (granted to themselves)' : ''}, code ${g.inviteCode}, ${g.grantedAt?.toISOString?.() ?? 'unknown date'}`);
    }
    console.log(`\nInvite links not created by an admin: ${suspiciousInvites.length}`);
    for (const i of suspiciousInvites) {
      console.log(`  code ${i.code}, created by ${i.createdBy}, ${i.isRedeemed ? `redeemed by ${i.redeemedBy}` : 'not redeemed'}`);
    }
    if (!suspiciousGrants.length && !suspiciousInvites.length) console.log('\nNothing to clean up.');
  }, 'Audit failed');
}

module.exports = { findNonAdminGrants };
