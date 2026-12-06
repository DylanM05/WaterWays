const UserSettings = require('../models/UserSettings');

const VALID = {
  temperatureUnit: new Set(['celsius', 'fahrenheit']),
  distanceUnit: new Set(['metric', 'imperial']),
  timeFormat: new Set(['12h', '24h']),
  defaultTab: new Set(['water', 'history', 'pressure', 'weather', 'hourlyforecast', 'weeklyforecast', 'map']),
  theme: new Set(['light', 'dark'])
};

exports.getUserSettings = async (req, res) => {
  const { userId } = req.params;
  if (!userId) return res.status(400).json({ error: 'User ID is required' });
  if (req.userId !== userId) return res.status(403).json({ error: 'Not authorized to view settings for this user' });
  try {
    const settings = await UserSettings.findOne({ userId }).lean();
    return settings ? res.status(200).json(settings) : res.status(404).json({ message: 'No settings found for this user', settings: null });
  } catch (error) {
    console.error('Error fetching user settings:', error);
    return res.status(500).json({ error: 'Failed to fetch user settings' });
  }
};

exports.saveUserSettings = async (req, res) => {
  const { userId } = req.params;
  const { settings } = req.body || {};
  if (!userId || typeof userId !== 'string') return res.status(400).json({ error: 'Valid user ID is required' });
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return res.status(400).json({ error: 'Settings must be a valid object' });
  if (req.userId !== userId) return res.status(403).json({ error: 'Not authorized to modify settings for this user' });

  const validatedSettings = {};
  for (const [prop, allowed] of Object.entries(VALID)) {
    if (settings[prop] === undefined) continue;
    if (!allowed.has(settings[prop])) return res.status(400).json({ error: `Invalid value for ${prop}` });
    validatedSettings[prop] = settings[prop];
  }
  try {
    const updated = await UserSettings.findOneAndUpdate(
      { userId }, { userId, settings: validatedSettings, lastUpdated: new Date() }, { new: true, upsert: true }
    );
    return res.status(200).json(updated);
  } catch (error) {
    console.error('Error saving user settings:', error);
    return res.status(500).json({ error: 'Failed to save user settings' });
  }
};
