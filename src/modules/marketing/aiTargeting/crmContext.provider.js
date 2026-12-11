import { MarketingApiError } from '../errors/marketingErrors.js';
import { TOZON_PLAZA_PAYMENT_PLANS } from './pricingPlans.calculator.js';

/**
 * Sandbox Read-Only CRM Commercial Context Provider.
 * Supplies verified synthetic TOZON PLAZA inventory, pricing, discounts,
 * installment terms, and available visual assets WITHOUT touching Production DB.
 */
const SANDBOX_PROJECTS = Object.freeze({
  3: {
    id: 3,
    name: 'ЖК TOZON PLAZA',
    code: '25601',
    city: 'Худжанд',
    currency: 'USD',
    installmentTerms: {
      downPaymentMinPct: 30,
      maxMonths: 24,
      markupPct: 0,
      verified: true,
    },
    paymentPlans: TOZON_PLAZA_PAYMENT_PLANS,
    availableAssets: [
      { id: 'asset_facade_1', type: 'PHOTO', label: 'Фасад ЖК TOZON PLAZA (Блок А/Б)' },
      { id: 'asset_plan_2k', type: 'LAYOUT', label: '2D-планировка 2к квартиры 62.50 м²' },
      { id: 'asset_plan_3k', type: 'LAYOUT', label: '2D-планировка 3к квартиры 84.70 м²' },
      { id: 'asset_tour_360', type: 'TOUR_360', label: '360° виртуальный тур типового этажа' },
    ],
    units: [
      {
        id: 301,
        projectId: 3,
        block: 'Блок А',
        floor: 5,
        unitNumber: 'А-501',
        rooms: 2,
        areaM2x100: 6250,
        status: 'FREE',
        pricePerM2Minor: 85000, // $850.00 / m2
        totalPriceMinor: 5312500, // $53,125.00
        discountMinor: 250000, // $2,500.00 verified discount
        discountLabel: 'Скидка при 30% ПВ (акция Блок А)',
        discountType: 'DOWN_PAYMENT',
        familyDiscountVerified: false,
        downPaymentDiscountVerified: true,
        salesVelocity: 'NORMAL',
      },
      {
        id: 302,
        projectId: 3,
        block: 'Блок А',
        floor: 9,
        unitNumber: 'А-902',
        rooms: 2,
        areaM2x100: 6420,
        status: 'FREE',
        pricePerM2Minor: 86000,
        totalPriceMinor: 5521200,
        discountMinor: 0,
        discountLabel: null,
        salesVelocity: 'SLOW',
      },
      {
        id: 303,
        projectId: 3,
        block: 'Блок Б',
        floor: 7,
        unitNumber: 'Б-704',
        rooms: 3,
        areaM2x100: 8470,
        status: 'FREE',
        pricePerM2Minor: 82000,
        totalPriceMinor: 6945400,
        discountMinor: 350000,
        discountLabel: 'Скидка на 3к квартиры',
        discountType: 'STANDARD',
        familyDiscountVerified: false,
        downPaymentDiscountVerified: false,
        salesVelocity: 'SLOW',
      },
      {
        id: 304,
        projectId: 3,
        block: 'Блок Б',
        floor: 3,
        unitNumber: 'Б-301',
        rooms: 1,
        areaM2x100: 4180,
        status: 'RESERVED',
        pricePerM2Minor: 88000,
        totalPriceMinor: 3678400,
        discountMinor: 0,
        discountLabel: null,
        salesVelocity: 'NORMAL',
      },
    ],
  },
});

export class SandboxCrmContextProvider {
  constructor(projectsOverride = null) {
    this._projects = projectsOverride || SANDBOX_PROJECTS;
  }

  /**
   * Returns read-only commercial catalog for a project (no buyer PII).
   */
  getProjectCatalog(projectId = 3) {
    const project = this._projects[Number(projectId)];
    if (!project) {
      throw new MarketingApiError(`Проект ID=${projectId} не найден в контексте CRM`, {
        code: 'MARKETING_PROJECT_NOT_FOUND',
        statusCode: 404,
      });
    }
    return {
      project: {
        id: project.id,
        name: project.name,
        code: project.code,
        city: project.city,
        currency: project.currency,
      },
      installmentTerms: project.installmentTerms || null,
      paymentPlans: project.paymentPlans || [],
      availableAssets: project.availableAssets || [],
      units: (project.units || []).map(u => ({ ...u })),
      stats: {
        totalUnits: (project.units || []).length,
        availableUnits: (project.units || []).filter(u => u.status === 'FREE').length,
        discountedUnits: (project.units || []).filter(u => u.status === 'FREE' && (u.discountMinor || 0) > 0).length,
        slowMovingUnits: (project.units || []).filter(u => u.status === 'FREE' && u.salesVelocity === 'SLOW').length,
      },
    };
  }

  /**
   * Resolves & validates commercial context for strategy generation.
   * Strictly checks unit ownership to projectId and flags missing commercial data
   * rather than inventing prices, discounts, or installment terms.
   */
  resolveCommercialContext({
    projectId = 3,
    unitSelectionMode = 'AVAILABLE',
    selectedUnitIds = [],
  } = {}) {
    const catalog = this.getProjectCatalog(projectId);
    const allUnits = catalog.units;

    let chosenUnits = [];
    if (Array.isArray(selectedUnitIds) && selectedUnitIds.length > 0) {
      const idSet = new Set(selectedUnitIds.map(Number));
      for (const uid of idSet) {
        const found = allUnits.find(u => u.id === uid);
        if (!found || found.projectId !== Number(projectId)) {
          throw new MarketingApiError(
            `Квартира ID=${uid} не принадлежит проекту "${catalog.project.name}" (ID=${projectId})`,
            { code: 'MARKETING_UNIT_PROJECT_MISMATCH', statusCode: 400 },
          );
        }
        chosenUnits.push(found);
      }
    } else if (unitSelectionMode === 'DISCOUNTED') {
      chosenUnits = allUnits.filter(u => u.status === 'FREE' && (u.discountMinor || 0) > 0);
    } else if (unitSelectionMode === 'SLOW_MOVING') {
      chosenUnits = allUnits.filter(u => u.status === 'FREE' && u.salesVelocity === 'SLOW');
    } else {
      chosenUnits = allUnits.filter(u => u.status === 'FREE');
    }

    const missingCommercialFields = [];
    if (chosenUnits.length === 0) {
      missingCommercialFields.push('available_units');
    }
    const pricedUnits = chosenUnits.filter(u => Number.isInteger(u.totalPriceMinor) && u.totalPriceMinor > 0);
    if (chosenUnits.length > 0 && pricedUnits.length === 0) {
      missingCommercialFields.push('verified_prices');
    }
    if (!catalog.installmentTerms || !catalog.installmentTerms.verified) {
      missingCommercialFields.push('installment_terms');
    }

    const discountedChosen = chosenUnits.filter(u => (u.discountMinor || 0) > 0);
    const minPriceMinor = pricedUnits.length > 0 ? Math.min(...pricedUnits.map(u => u.totalPriceMinor)) : null;
    const maxPriceMinor = pricedUnits.length > 0 ? Math.max(...pricedUnits.map(u => u.totalPriceMinor)) : null;
    const minAreaM2x100 = chosenUnits.length > 0 ? Math.min(...chosenUnits.map(u => u.areaM2x100)) : null;
    const maxAreaM2x100 = chosenUnits.length > 0 ? Math.max(...chosenUnits.map(u => u.areaM2x100)) : null;
    const roomOptions = [...new Set(chosenUnits.map(u => u.rooms))].sort((a, b) => a - b);

    return {
      source: 'CRM_SANDBOX_READ_ONLY',
      project: catalog.project,
      installmentTerms: catalog.installmentTerms,
      paymentPlans: catalog.paymentPlans || [],
      availableAssets: catalog.availableAssets,
      selectedUnits: chosenUnits,
      verifiedDiscounts: discountedChosen.map(u => ({
        unitId: u.id,
        unitNumber: u.unitNumber,
        discountMinor: u.discountMinor,
        discountLabel: u.discountLabel,
        discountType: u.discountType || 'STANDARD',
        familyDiscountVerified: Boolean(u.familyDiscountVerified === true),
        downPaymentDiscountVerified: Boolean(u.downPaymentDiscountVerified === true),
      })),
      summary: {
        unitsCount: chosenUnits.length,
        roomOptions,
        minAreaM2x100,
        maxAreaM2x100,
        minPriceMinor,
        maxPriceMinor,
        hasVerifiedDiscounts: discountedChosen.length > 0,
      },
      missingCommercialFields,
      hasSufficientCommercialData: missingCommercialFields.length === 0,
    };
  }
}

/**
 * Factory for TOZON PLAZA Actual Pricing CRM Context (M03.6 §3 & §6).
 * Uses ONLY the owner-approved 11-plan pricing table (36m / 40m / 100% full payment).
 * Contains ZERO legacy 24-month terms and ZERO synthetic $2,500 / $3,500 discounts.
 */
export function createTozonPlazaActualPricingProvider({ allowedPlanCodes = null } = {}) {
  const plans = Array.isArray(allowedPlanCodes) && allowedPlanCodes.length > 0
    ? TOZON_PLAZA_PAYMENT_PLANS.filter(p => allowedPlanCodes.includes(p.planCode))
    : TOZON_PLAZA_PAYMENT_PLANS;

  const baseProject = SANDBOX_PROJECTS[3];
  const minPlanPricePerM2 = Math.min(...plans.map(p => p.pricePerM2Minor));
  const actualUnits = [
    {
      id: 311,
      projectId: 3,
      block: 'Блок А',
      floor: 5,
      unitNumber: 'А-501',
      rooms: 2,
      areaM2x100: 6250,
      status: 'FREE',
      pricePerM2Minor: minPlanPricePerM2,
      totalPriceMinor: Math.round((6250 * minPlanPricePerM2) / 100),
      discountMinor: 0,
      discountLabel: null,
      discountType: null,
      familyDiscountVerified: false,
      downPaymentDiscountVerified: false,
      salesVelocity: 'NORMAL',
    },
    {
      id: 312,
      projectId: 3,
      block: 'Блок Б',
      floor: 7,
      unitNumber: 'Б-704',
      rooms: 3,
      areaM2x100: 8470,
      status: 'FREE',
      pricePerM2Minor: minPlanPricePerM2,
      totalPriceMinor: Math.round((8470 * minPlanPricePerM2) / 100),
      discountMinor: 0,
      discountLabel: null,
      discountType: null,
      familyDiscountVerified: false,
      downPaymentDiscountVerified: false,
      salesVelocity: 'SLOW',
    },
  ];

  const minDp = Math.min(...plans.map(p => p.downPaymentPct));
  const maxMonths = Math.max(...plans.map(p => p.installmentMonths));

  const provider = new SandboxCrmContextProvider({
    3: {
      id: baseProject.id,
      name: baseProject.name,
      code: baseProject.code,
      city: baseProject.city,
      currency: baseProject.currency,
      installmentTerms: {
        downPaymentMinPct: minDp,
        maxMonths,
        markupPct: null, // Pricing strictly governed by 11-plan tariff matrix; do NOT invent "0% / беспроцентная"
        verified: true,
        interestFreeConfirmed: false,
        noExtraFeesVerified: false,
      },
      paymentPlans: plans,
      availableAssets: baseProject.availableAssets,
      units: actualUnits,
    },
  });

  const origResolve = provider.resolveCommercialContext.bind(provider);
  provider.resolveCommercialContext = (args) => ({
    ...origResolve(args),
    source: 'CRM_TOZON_PLAZA_ACTUAL_PRICING',
  });
  return provider;
}
