const Admin = require('../models/Admin');
const InviteLink = require('../models/InviteLink');
const LifetimePremium = require('../models/LifetimePremium');
const { runScript } = require('../utilities/database');

// Until the invite routes required an admin, any signed-in user could create an invite link and redeem it
// for lifetime premium. This lists grants and invite links that didn't come from an admin. Read-only.

async function findNonAdminGrants() {
    const [adminDocs, grants, invites] = await Promise.all([
        Admin.find({ status: true }).select('userId').lean(),
        LifetimePremium.find().sort({ grantedAt: 1 }).lean(),
        InviteLink.find().sort({ createdAt: 1 }).lean()
    ]);
    const admins = new Set(adminDocs.map(admin => admin.userId));
    return {
        admins,
        grants,
        invites,
        suspiciousGrants: grants.filter(grant => !admins.has(grant.grantedBy)),
        suspiciousInvites: invites.filter(invite => !admins.has(invite.createdBy))
    };
}

if (require.main === module) {
    runScript(async () => {
        const { admins, grants, invites, suspiciousGrants, suspiciousInvites } = await findNonAdminGrants();
        console.log(`Admins: ${admins.size}. Lifetime grants: ${grants.length}. Invite links (unexpired): ${invites.length}.`);
        console.log(`\nLifetime grants not made by an admin: ${suspiciousGrants.length}`);
        for (const grant of suspiciousGrants) {
            const selfGranted = grant.grantedBy === grant.userId ? ' (granted to themselves)' : '';
            console.log(`  user ${grant.userId}, granted by ${grant.grantedBy}${selfGranted}, code ${grant.inviteCode}, ${grant.grantedAt?.toISOString?.() ?? 'unknown date'}`);
        }
        console.log(`\nInvite links not created by an admin: ${suspiciousInvites.length}`);
        for (const invite of suspiciousInvites) {
            console.log(`  code ${invite.code}, created by ${invite.createdBy}, ${invite.isRedeemed ? `redeemed by ${invite.redeemedBy}` : 'not redeemed'}`);
        }
        if (!suspiciousGrants.length && !suspiciousInvites.length) console.log('\nNothing to clean up.');
    }, { errorPrefix: 'Audit failed' });
}

module.exports = { findNonAdminGrants };
