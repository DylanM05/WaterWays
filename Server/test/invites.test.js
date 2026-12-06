// Invite links grant lifetime premium: only admins may create or list them, and each redeems once.
const { bearer, clerkTestTokens, fakeModel, serve } = require('./helpers');

const sessionToken = clerkTestTokens();

const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Admin = require('../models/Admin');
const InviteLink = require('../models/InviteLink');
const LifetimePremium = require('../models/LifetimePremium');

const CODE = 'a1b2c3d4e5f6';
const as = user => bearer(sessionToken({ sub: user }));

let api;
let invites;
let lifetime;

before(async () => {
  console.error = () => {};
  const app = express();
  app.use(express.json());
  app.use('/inv', require('../routes/inviteRoutes'));
  app.use('/admin', require('../routes/adminRoutes'));
  api = await serve(app);
});

after(() => api.close());

beforeEach(() => {
  fakeModel(Admin, [
    { userId: 'user_admin', status: true },
    { userId: 'user_former_admin', status: false },
    // The unique index is on {userId, status}, so one user can have both rows: the false one wins.
    { userId: 'user_revoked', status: true },
    { userId: 'user_revoked', status: false }
  ]);
  invites = fakeModel(InviteLink, [{
    code: CODE, createdBy: 'user_admin', isRedeemed: false, redeemedBy: null, createdAt: new Date()
  }]);
  lifetime = fakeModel(LifetimePremium);
  InviteLink.create = async (doc) => {
    const created = { isRedeemed: false, redeemedBy: null, createdAt: new Date(), ...doc };
    invites.push(created);
    return created;
  };
});

test('only admins can create invite links', async () => {
  assert.equal((await api.request('/inv/generate', { method: 'POST' })).status, 401);
  assert.equal((await api.request('/inv/generate', { method: 'POST', headers: as('user_member') })).status, 403);
  assert.equal((await api.request('/inv/generate', { method: 'POST', headers: as('user_former_admin') })).status, 403);
  assert.equal(invites.length, 1);

  const created = await api.request('/inv/generate', { method: 'POST', headers: as('user_admin') });
  assert.equal(created.status, 200);
  assert.equal(invites.length, 2);
  assert.equal(invites[1].createdBy, 'user_admin');
  assert.match(invites[1].code, /^[0-9a-f]{32}$/);
});

test('a user with both an admin row and a revoked row is not an admin', async () => {
  assert.equal((await api.request('/inv/generate', { method: 'POST', headers: as('user_revoked') })).status, 403);
  assert.equal((await api.request('/inv/list', { headers: as('user_revoked') })).status, 403);
  assert.equal(invites.length, 1);

  assert.deepEqual((await api.request('/admin/check', { headers: as('user_revoked') })).body, { isAdmin: false });
  assert.deepEqual((await api.request('/admin/check', { headers: as('user_former_admin') })).body, { isAdmin: false });
  assert.deepEqual((await api.request('/admin/check', { headers: as('user_member') })).body, { isAdmin: false });
  assert.deepEqual((await api.request('/admin/check', { headers: as('user_admin') })).body, { isAdmin: true });
  assert.equal((await api.request('/admin/check')).status, 401);
});

test('only admins can list invite links', async () => {
  assert.equal((await api.request('/inv/list', { headers: as('user_member') })).status, 403);
  const listed = await api.request('/inv/list', { headers: as('user_admin') });
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.inviteLinks.map(invite => invite.code), [CODE]);
});

test('redeeming a code grants lifetime premium once', async () => {
  const redeemed = await api.request('/inv/redeem', { method: 'POST', headers: as('user_member'), body: { code: CODE } });
  assert.equal(redeemed.status, 200);
  assert.deepEqual(lifetime.map(grant => [grant.userId, grant.grantedBy]), [['user_member', 'user_admin']]);
  assert.equal(invites[0].redeemedBy, 'user_member');

  const again = await api.request('/inv/redeem', { method: 'POST', headers: as('user_other'), body: { code: CODE } });
  assert.equal(again.status, 404);
  assert.equal(lifetime.length, 1);
});

test('two people redeeming the same code at once: only one succeeds', async () => {
  const [first, second] = await Promise.all(['user_one', 'user_two'].map(user =>
    api.request('/inv/redeem', { method: 'POST', headers: as(user), body: { code: CODE } })));
  assert.deepEqual([first.status, second.status].sort(), [200, 404]);
  assert.equal(lifetime.length, 1);
});

test('signed-out requests cannot use up a code', async () => {
  assert.equal((await api.request('/inv/redeem', { method: 'POST', body: { code: CODE } })).status, 401);
  assert.equal(invites[0].isRedeemed, false);
});

test('existing lifetime members are turned away without using up the code', async () => {
  lifetime.push({ userId: 'user_member', grantedBy: 'user_admin', inviteCode: 'ffffffffffff' });
  const response = await api.request('/inv/redeem', { method: 'POST', headers: as('user_member'), body: { code: CODE } });
  assert.equal(response.status, 400);
  assert.equal(invites[0].isRedeemed, false);
});

test('a failed grant releases the code only if still claimed by the same user', async () => {
  LifetimePremium.create = async () => { throw new Error('database unavailable'); };
  const response = await api.request('/inv/redeem', { method: 'POST', headers: as('user_member'), body: { code: CODE } });
  assert.equal(response.status, 500);
  assert.equal(invites[0].isRedeemed, false);
  assert.equal(invites[0].redeemedBy, null);

  // If another owner now holds the code by the time rollback runs, rollback must not clear their claim.
  LifetimePremium.create = async () => {
    invites[0].redeemedBy = 'user_other';
    throw new Error('database unavailable');
  };
  const scoped = await api.request('/inv/redeem', { method: 'POST', headers: as('user_member'), body: { code: CODE } });
  assert.equal(scoped.status, 500);
  assert.equal(invites[0].isRedeemed, true);
  assert.equal(invites[0].redeemedBy, 'user_other');
});

test('expired invite links are rejected at query time even before TTL deletion', async () => {
  invites[0].createdAt = new Date(Date.now() - (InviteLink.INVITE_LIFETIME_SECONDS + 60) * 1000);
  const response = await api.request('/inv/redeem', { method: 'POST', headers: as('user_member'), body: { code: CODE } });
  assert.equal(response.status, 404);
  assert.equal(invites[0].isRedeemed, false);
  assert.equal(lifetime.length, 0);
});

test('new 32-character codes redeem, as do the older 12-character ones', async () => {
  const created = await api.request('/inv/generate', { method: 'POST', headers: as('user_admin') });
  const code = invites[1].code;
  assert.equal(created.status, 200);
  const redeemed = await api.request('/inv/redeem', { method: 'POST', headers: as('user_member'), body: { code } });
  assert.equal(redeemed.status, 200);
  assert.equal(invites[1].redeemedBy, 'user_member');

  const old = await api.request('/inv/redeem', { method: 'POST', headers: as('user_other'), body: { code: CODE } });
  assert.equal(old.status, 200);
  assert.equal(invites[0].redeemedBy, 'user_other');
});

test('malformed codes are rejected', async () => {
  for (const code of ['x'.repeat(12), 'a'.repeat(11), 'a'.repeat(13), 'a'.repeat(31), 'a'.repeat(33), 'a'.repeat(64)]) {
    const response = await api.request('/inv/redeem', { method: 'POST', headers: as('user_member'), body: { code } });
    assert.equal(response.status, 400, code);
  }
});

test('the lifetime audit flags grants and invite links that did not come from an admin', async () => {
  const { findNonAdminGrants } = require('../scripts/auditLifetimePremium');
  invites.push({ code: 'bbbbbbbbbbbb', createdBy: 'user_member', isRedeemed: true, redeemedBy: 'user_member' });
  invites.push({ code: 'cccccccccccc', createdBy: 'user_former_admin', isRedeemed: false, redeemedBy: null });
  lifetime.push({ userId: 'user_friend', grantedBy: 'user_admin', inviteCode: CODE });
  lifetime.push({ userId: 'user_member', grantedBy: 'user_member', inviteCode: 'bbbbbbbbbbbb' });

  const { suspiciousGrants, suspiciousInvites } = await findNonAdminGrants();
  assert.deepEqual(suspiciousGrants.map(grant => grant.userId), ['user_member']);
  assert.deepEqual(suspiciousInvites.map(invite => invite.code).sort(), ['bbbbbbbbbbbb', 'cccccccccccc']);
});
