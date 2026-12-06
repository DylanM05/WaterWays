const router = require('express').Router();
const Details = require('../controllers/detailsController');
const History = require('../controllers/historyController');
const { requireAuth } = require('../middleware/authMiddleware');
const { requirePremium } = require('../middleware/premiumMiddleware');
const { cacheFor } = require('../middleware/cacheControl');

const STATION_INFO = cacheFor(86400);
const RIVER_LIST = cacheFor(3600);
const WEATHER = cacheFor(900);
const READINGS = cacheFor(300);

router.get('/coordinates/:id', STATION_INFO, Details.getCoordinates);
router.get('/weather/:id', WEATHER, Details.getWeather);
router.get('/pressure/:id', WEATHER, Details.getPressure);
router.get('/weather/hourly/:id', WEATHER, Details.getHourlyWeather);
router.get('/rivers/:province', RIVER_LIST, Details.getRiversByProvince);
router.get('/province-counts', RIVER_LIST, Details.getProvinceCounts);
router.get('/weather/weekly/:id', WEATHER, Details.getWeeklyWeather);
router.get('/alerts/:id', READINGS, Details.getWeatherAlerts);
router.get('/latest-water-data', READINGS, Details.getLatestWaterDataBatch);
router.get('/latest-water-data/:id', READINGS, Details.getLatestWaterData);
router.get('/water-data/:id/:days', READINGS, Details.getWaterData);
router.get('/water-archive/:id/:period', requireAuth, requirePremium, Details.getArchivedWaterData);
router.get('/water-history/:id', requireAuth, requirePremium, History.getWaterHistory);
router.get('/water-records/:id', requireAuth, requirePremium, History.getWaterRecords);

module.exports = router;
