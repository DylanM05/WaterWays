const UserVisit = require('../models/UserVisits');

const VISITOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const localDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

exports.logUserVisit = async (req, res) => {
  const { userId } = req.body || {};
  if (typeof userId !== 'string' || !VISITOR_ID.test(userId)) {
    return res.status(400).json({ error: 'A valid userId is required' });
  }
  try {
    const now = new Date();
    const day = localDay(now);
    await UserVisit.findOneAndUpdate({ userId, day }, { $setOnInsert: { userId, day, timestamp: now } }, { upsert: true });
    return res.status(200).json({ message: 'Visit logged' });
  } catch (error) {
    console.error('Error logging user visit:', error);
    return res.status(200).json({ message: 'Log attempt processed' });
  }
};

const dailyRange = now => {
  const start = new Date(now), end = new Date(now);
  start.setHours(0, 0, 0, 0);
  end.setHours(23, 59, 59, 999);
  return { $gte: start, $lte: end };
};

const weeklyRange = now => {
  const start = new Date(now);
  start.setDate(now.getDate() - 7);
  start.setHours(0, 0, 0, 0);
  return { $gte: start, $lte: now };
};

async function countVisitors(timestamp) {
  const [row] = await UserVisit.aggregate([
    { $match: { userId: { $exists: true }, ...(timestamp && { timestamp }) } },
    { $group: { _id: '$userId' } },
    { $count: 'count' }
  ]).allowDiskUse(true);
  return row?.count ?? 0;
}

const visitorCounts = (...stats) => async (req, res) => {
  const now = new Date();
  try {
    const pairs = await Promise.all(stats.map(async ([key, range]) => [key, await countVisitors(range?.(now))]));
    return res.json(Object.fromEntries(pairs));
  } catch (error) {
    console.error('Error getting visitor stats:', error);
    return res.status(500).json({ error: stats.length > 1 ? 'Failed to retrieve combined visitor stats' : 'Failed to retrieve unique visitor count' });
  }
};

const daily = ['uniqueVisitorsToday', dailyRange];
const weekly = ['uniqueVisitorsLast7Days', weeklyRange];
const allTime = ['uniqueVisitorsAllTime'];

exports.getUniqueVisitorsToday = visitorCounts(daily);
exports.getUniqueVisitorsWeekly = visitorCounts(weekly);
exports.getUniqueVisitorsAllTime = visitorCounts(allTime);
exports.getAllVisitorStats = visitorCounts(daily, weekly, allTime);
