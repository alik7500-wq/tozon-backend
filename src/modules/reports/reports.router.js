import { Router } from 'express';
import { ReportsRepository } from './reports.repository.js';
import { ManagerPerformanceService } from './managerPerformance.service.js';
import { SalesAnalyticsService } from './salesAnalytics.service.js';
import { SalesControlService } from './salesControl.service.js';
import { DailyBriefingService } from './dailyBriefing.service.js';
import { WeeklyDynamicsService } from './weeklyDynamics.service.js';
import { BlockPlanFactService } from './blockPlanFact.service.js';
import { SalesManagementExportService } from './salesManagementExport.service.js';
import { ApartmentSalesReportService } from './apartmentSalesReport.service.js';
import { ProjectDashboardService } from './projectDashboard.service.js';
import { projectDashboardWorkbook, listWorkbook } from './projectDashboardExcel.js';
import { marketingAttributionService } from './marketingAttribution.service.js';
import { protect } from '../../middleware/auth.middleware.js';

const router = Router();

// Protect all reports routes
router.use(protect);

router.get('/analytics-1', async (req, res, next) => {
  try {
    const filters = {
      projectId: req.query.projectId,
      unitType: req.query.unitType,
    };
    const data = await ReportsRepository.getAnalyticsOne(filters);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/analytics-2', async (req, res, next) => {
  try {
    const filters = {
      projectId: req.query.projectId,
      year: req.query.year,
    };
    const data = await ReportsRepository.getAnalyticsTwo(filters);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/analytics-3', async (req, res, next) => {
  try {
    const filters = {
      projectId: req.query.projectId,
      year: req.query.year,
    };
    const data = await ReportsRepository.getAnalyticsThree(filters);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/summary', async (req, res, next) => {
  try {
    const data = await ReportsRepository.getSummaryReports();
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/manager-performance', async (req, res, next) => {
  try {
    const filters = {
      period: req.query.period,
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      managerId: req.query.managerId,
      projectId: req.query.projectId
    };
    const data = await ManagerPerformanceService.getPerformanceData(filters, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/manager-performance/drilldown', async (req, res, next) => {
  try {
    const data = await ManagerPerformanceService.getDrilldownData({
      ...req.query,
      expectedSnapshotHash: req.query.expectedSnapshotHash
    }, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/manager-performance/export.xlsx', async (req, res, next) => {
  try {
    const buffer = await ManagerPerformanceService.exportPerformanceWorkbook(req.query, req.user);
    const dateStr = new Date().toISOString().split('T')[0];
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="tozon_manager_performance_${dateStr}.xlsx"`);
    res.status(200).send(Buffer.from(buffer));
  } catch (error) {
    next(error);
  }
});

// Phase 3.5: Sales Launch Analytics Suite
router.get('/sales-plan-fact', async (req, res, next) => {
  try {
    const data = await SalesAnalyticsService.getPlanFactAnalytics(req.query, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/sales-funnel', async (req, res, next) => {
  try {
    const data = await SalesAnalyticsService.getSalesFunnelAnalytics(req.query, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/sales-managers', async (req, res, next) => {
  try {
    const data = await SalesAnalyticsService.getEnhancedManagerPerformance(req.query, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/apartment-demand', async (req, res, next) => {
  try {
    const data = await SalesAnalyticsService.getApartmentDemandAnalytics(req.query, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/sales-analytics-export', async (req, res, next) => {
  try {
    const exportType = req.query.type || 'plan_fact';
    const isCsvRequested = req.query.format === 'csv';

    if (isCsvRequested) {
      const csvContent = await SalesAnalyticsService.exportSalesAnalyticsCsv(exportType, req.query, req.user);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="tozon_sales_analytics_${exportType}.csv"`);
      return res.status(200).send(csvContent);
    }

    const buffer = await SalesAnalyticsService.exportSalesAnalyticsXlsx(exportType, req.query, req.user);
    const dateStr = new Date().toISOString().split('T')[0];
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="tozon_sales_analytics_${exportType}_${dateStr}.xlsx"`);
    res.status(200).send(Buffer.from(buffer));
  } catch (error) {
    next(error);
  }
});

router.get('/sales-analytics-export.xlsx', async (req, res, next) => {
  try {
    const exportType = req.query.type || 'plan_fact';
    const buffer = await SalesAnalyticsService.exportSalesAnalyticsXlsx(exportType, req.query, req.user);
    const dateStr = new Date().toISOString().split('T')[0];
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="tozon_sales_analytics_${exportType}_${dateStr}.xlsx"`);
    res.status(200).send(Buffer.from(buffer));
  } catch (error) {
    next(error);
  }
});

// Phase 3.6: Sales Supervisor Control Dashboard
router.get('/sales-control', async (req, res, next) => {
  try {
    const data = await SalesControlService.getControlDashboardData(req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

// Phase 3.7.1: Daily Briefing, Weekly Dynamics & Block Plan-Fact
router.get('/daily-briefing', async (req, res, next) => {
  try {
    const data = await DailyBriefingService.getDailyBriefing(req.query, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/weekly-dynamics', async (req, res, next) => {
  try {
    const data = await WeeklyDynamicsService.getWeeklyDynamics(req.query, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/plan-fact/blocks', async (req, res, next) => {
  try {
    const data = await BlockPlanFactService.getBlockPlanFact(req.query, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

// Phase 3.7.3: Sales Management Multi-Sheet Excel Workbook Export
router.get('/sales-management/export.xlsx', async (req, res, next) => {
  try {
    const buffer = await SalesManagementExportService.generateSalesManagementWorkbook(req.query, req.user);
    const dateStr = req.query.date || new Date().toISOString().split('T')[0];
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="tozon-sales-management-${dateStr}.xlsx"`);
    res.status(200).send(Buffer.from(buffer));
  } catch (error) {
    next(error);
  }
});

// Apartment Sales Report by Blocks (TOZON PLAZA / TOZON PLAZA-2)
router.get('/project-dashboard', async (req, res, next) => {
  try {
    const data = await ProjectDashboardService.getProjectDashboard(req.query, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/project-dashboard/export.xlsx', async (req, res, next) => {
  try {
    const data = await ProjectDashboardService.getProjectDashboard(req.query, req.user);
    const buffer = await projectDashboardWorkbook(data);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="tozon-project-dashboard-${data.asOf || 'report'}.xlsx"`);
    res.status(200).send(Buffer.from(buffer));
  } catch (error) {
    next(error);
  }
});

// One list from a dashboard window (clients behind a clickable number), as a printable Excel sheet
router.post('/project-dashboard/list.xlsx', async (req, res, next) => {
  try {
    const buffer = await listWorkbook(req.body);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="tozon-dashboard-list.xlsx"');
    res.status(200).send(Buffer.from(buffer));
  } catch (error) {
    next(error);
  }
});

router.get('/apartment-sales', async (req, res, next) => {
  try {
    const data = await ApartmentSalesReportService.getApartmentSalesReport(req.query, req.user);
    res.status(200).json({ status: 'success', data });
  } catch (error) {
    next(error);
  }
});

router.get('/apartment-sales/export.xlsx', async (req, res, next) => {
  try {
    const buffer = await ApartmentSalesReportService.generateExcelWorkbook(req.query, req.user);
    const start = req.query.startDate || 'period';
    const end = req.query.endDate || 'report';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="tozon-apartment-sales-${start}-${end}.xlsx"`);
    res.status(200).send(Buffer.from(buffer));
  } catch (error) {
    next(error);
  }
});

// Marketing Partners Directory (V3 Apartment Sales & Commissions Control)
router.get('/marketing-partners', async (req, res, next) => {
  try {
    const includeInactive = req.query.includeInactive === 'true' || req.query.includeInactive === '1';
    const partners = await marketingAttributionService.getMarketingPartners({
      includeInactive,
      user: req.user,
    });
    res.status(200).json({ status: 'success', data: { partners } });
  } catch (error) {
    next(error);
  }
});

router.post('/marketing-partners', async (req, res, next) => {
  try {
    const partner = await marketingAttributionService.createMarketingPartner(req.body, req.user);
    res.status(201).json({ status: 'success', data: { partner } });
  } catch (error) {
    next(error);
  }
});

router.patch('/marketing-partners/:id', async (req, res, next) => {
  try {
    const partner = await marketingAttributionService.updateMarketingPartner(req.params.id, req.body, req.user);
    res.status(200).json({ status: 'success', data: { partner } });
  } catch (error) {
    next(error);
  }
});

export default router;
