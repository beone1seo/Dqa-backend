import { ServiceModel } from '../catalog/service.model.js';
import { getAdminHealthCheck } from '../health-check/health-check.service.js';
import { UserModel } from '../users/user.model.js';

const DAY = 24 * 60 * 60 * 1000;

/** Figures of the dashboard Overview page. */
export async function getOverview() {
  const now = Date.now();
  const since7 = new Date(now - 7 * DAY);
  const since30 = new Date(now - 30 * DAY);
  const since14 = new Date(now - 13 * DAY);
  since14.setUTCHours(0, 0, 0, 0);

  const [
    totalUsers,
    verifiedUsers,
    newUsers7,
    newUsers30,
    admins,
    totalServices,
    activeServices,
    mainServices,
    registrations,
    healthCheck,
  ] = await Promise.all([
    UserModel.countDocuments({}),
    UserModel.countDocuments({ isEmailVerified: true }),
    UserModel.countDocuments({ createdAt: { $gte: since7 } }),
    UserModel.countDocuments({ createdAt: { $gte: since30 } }),
    UserModel.countDocuments({ role: 'admin' }),
    ServiceModel.countDocuments({}),
    ServiceModel.countDocuments({ isActive: true }),
    ServiceModel.countDocuments({ parent: null }),
    UserModel.aggregate<{ _id: string; count: number }>([
      { $match: { createdAt: { $gte: since14 } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } },
    ]),
    getAdminHealthCheck(),
  ]);

  // Registrations per day for the last 14 days (zero-filled).
  const perDay = new Map(registrations.map((row) => [row._id, row.count]));
  const daily = Array.from({ length: 14 }, (_, index) => {
    const day = new Date(since14.getTime() + index * DAY).toISOString().slice(0, 10);
    return { date: day, count: perDay.get(day) ?? 0 };
  });

  const activeQuestions = healthCheck.questions.filter((q) => q.isActive);
  return {
    users: {
      total: totalUsers,
      verified: verifiedUsers,
      pending: totalUsers - verifiedUsers,
      newLast7Days: newUsers7,
      newLast30Days: newUsers30,
      admins,
      dailyRegistrations: daily,
    },
    services: {
      total: totalServices,
      active: activeServices,
      inactive: totalServices - activeServices,
      main: mainServices,
      subServices: totalServices - mainServices,
    },
    healthCheck: {
      questions: healthCheck.questions.length,
      activeQuestions: activeQuestions.length,
      options: activeQuestions.reduce((sum, q) => sum + q.options.length, 0),
      warnings: healthCheck.warnings,
    },
  };
}
