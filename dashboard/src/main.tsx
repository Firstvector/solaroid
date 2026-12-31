import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  CalendarClock,
  CalendarRange,
  ChartNoAxesCombined,
  CheckCircle2,
  CircleAlert,
  Eye,
  FileText,
  GitCompareArrows,
  Info,
  LayoutDashboard,
  List,
  LogOut,
  PanelsTopLeft,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ToggleLeft,
  ToggleRight,
  X,
} from "lucide-react";
import { configureDashboardAccess, getMonthDocumentUrl, loadDashboardData, loadPlantComparisons } from "./data/supabase";
import { useDashboardData } from "./data/use-dashboard-data";
import { usePayments, type PaymentsState } from "./data/use-payments";
import { rememberedPortalPlantId, rememberPortalPlant } from "./data/portal-preferences";
import { API_URL, APP_MODE, RUNTIME_ACCESS_TOKEN, SUPABASE_ANON_KEY, SUPABASE_URL } from "./config";
import { moneyFromUah, moneyFromUsd, moneyToUah, rowRoiMoney, sumRowsFromUah, sumRowsRoiMoney, type Currency } from "./domain/money";
import { calculateCommercialEndRecovery, calculatePayback } from "./domain/payback";
import { calculateForecast, type ForecastResult } from "./domain/forecast";
import { sortRows } from "./domain/table-sort";
import { calculateFines, type MonthFines, type MonthPayment } from "./domain/fines";
import { plantSpendingTypeLabel, plantSpendingTypeTotals } from "./domain/spendings";
import {
  MIN_COMPARISON_PLANTS,
  comparisonPeriods,
  normalizeComparisonSelection,
  sameComparisonPlants,
  type PlantComparisonSelection,
} from "./domain/plant-comparison";
import { calendarPeriods, combinedBounds, latestDailyMonthRange, monthKey, orderedBounds, resolveDailyRange, shiftDayKey, type DailyRangeKey, type DateBounds } from "./domain/date-range";
import type { GreenTariffReconciliationValue, GreenTariffReport, MonthReceipt, MonthTariffScenario } from "./domain/types";
import {
  HOUR_MS,
  comparisonMetricDelta,
  dateWeightedProjectionCapacity,
  expectedProductionForMonth,
  expectedProductionForRow,
  exportPayout as splitExportPayout,
  exportTotal,
  greenTariffReceiptReconciliation,
  gridOffHours,
  gridPeriodTotals,
  gridTimeShares,
  importCostBreakdown,
  investmentUsdRateForDate,
  monthlyPaceEstimate,
  monthlyPaceEstimateByZone,
  normalizedProductionPerformance,
  projectionCapacityRangeForRow,
  projectConsumptionWithoutPlant,
  repriceMonthRow,
  regularImportDayPrice,
  regularImportNightPrice,
  solarCoveragePercent,
  totalInvestmentMoney,
  type EnergyByZone,
  type GridTotals,
  type ImportCostBreakdown,
} from "./domain/formulas";
import type { DataState, GridHistoryDay, LoadedData, MonthRow, PlantComparison, PlantSpending, ProductionProjection, PvField, Tariff } from "./domain/types";
import { GridOutageDetails } from "./GridOutageDetails";
import { ComparisonPlantPicker } from "./ComparisonPlantPicker";
import { InfoPopup } from "./InfoPopup";
import { MarketPricesView } from "./MarketPrices";
import { FinesDetails, FinesInfo, PaidMark, PaymentDetails, PaymentEditor, PaymentsSection, RecordPaymentButton, paymentCopy } from "./Payments";
import { PdfPreview } from "./PdfPreview";
import { RecordsButton, RecordsModal } from "./Records";
import { formatGridDuration, formatGridShare } from "./format-grid-duration";
import type { CalculationLinkKey } from "./calculation-links";
import {
  CalculationSteps,
  CalculationTraceRows,
  FormulaResult,
  LinkedCalculation,
  MathInfo,
  StackedValues,
  linkedValue,
  type CalculationInputGroup,
  type MathInfoRow,
  type StackedValueRow,
} from "./LinkedCalculation";
import { WithoutPlantConsumption } from "./WithoutPlantConsumption";
import "./styles.css";
import "./market-prices.css";

type RangeKey = "all" | "range";
type OverviewMode = "monthly" | "daily";
type ViewMode = OverviewMode | "comparison" | "market";
type PlantComparisonMode = "daily" | "monthly";
type DocumentsView = "list" | "pdf" | "details" | "payment";
type ReceiptDetailsTab = "reconciliation" | "data";
type TariffScenarioCell = "export" | "import" | "usdRate";
const monthRangePresets = [1, 3, 6, 12] as const;
const dailyRangePresets = [7, 14, 21, 30] as const;
type Lang = "en" | "uk";
const IS_HA_MODE = APP_MODE === "ha";
interface PlantComparisonEntry {
  readonly plantId: string;
  readonly data?: PlantComparison;
}

interface PlantComparisonResult {
  readonly mode: PlantComparisonMode;
  readonly period: string;
  readonly entries: readonly PlantComparisonEntry[];
}
interface ChartInfoModal {
  readonly kind: "chartInfo";
  readonly title: string;
  readonly body: React.ReactNode;
}
interface FinanceSummaryInfoModal {
  readonly kind: "financeSummary";
  readonly row?: MonthRow;
}

interface PreservedViewProps {
  readonly children: React.ReactNode;
  readonly dependencies: readonly unknown[];
}

interface ViewPresentation {
  readonly lang: Lang;
  readonly currency: Currency;
}

interface ViewPresentationState {
  readonly monthly: ViewPresentation;
  readonly daily: ViewPresentation;
  readonly comparison: ViewPresentation;
  readonly market: ViewPresentation;
}

const PreservedView = React.memo(
  function PreservedView({ children }: PreservedViewProps) {
    return children;
  },
  (previous, next) => previous.dependencies.length === next.dependencies.length
    && previous.dependencies.every((dependency, index) => Object.is(dependency, next.dependencies[index])),
);
type InfoModal =
  | "productionExport"
  | "netPayment"
  | "finesInfo"
  | "totalConsumption"
  | "usdRate"
  | "importPrice"
  | "roi"
  | "investmentDetails"
  | "investmentForecast"
  | {
    readonly kind: "importSplit" | "exportSplit" | "consumedSplit" | "lossesSplit" | "exportPrice" | "roiCalc" | "utilityMeter";
    readonly row: MonthRow;
  }
  | {
    readonly kind: "consumedTotals";
    readonly rows: readonly MonthRow[];
  }
  | {
    readonly kind: "fines";
    readonly row: MonthRow;
  }
  | FinanceSummaryInfoModal
  | ChartInfoModal;

type AuthMode = "sign-in" | "sign-up" | "recover" | "reset";
interface PortalSession {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expires_at?: number;
  readonly user?: PortalUser;
}

interface PortalUser {
  readonly id: string;
  readonly email?: string;
  readonly confirmed_at?: string | null;
  readonly email_confirmed_at?: string | null;
}

interface PortalPlant {
  readonly id: string;
}

interface PortalAuthResponse {
  readonly access_token?: string;
  readonly refresh_token?: string;
  readonly expires_in?: number;
  readonly user?: PortalUser;
  readonly error?: string;
  readonly error_description?: string;
  readonly msg?: string;
}

interface PortalAccessResponse {
  readonly ok: boolean;
  readonly plants?: readonly PortalPlant[];
  readonly message?: string;
}

interface PortalCopy {
  readonly brand: string;
  readonly signIn: string;
  readonly signUp: string;
  readonly email: string;
  readonly password: string;
  readonly newPassword: string;
  readonly enter: string;
  readonly create: string;
  readonly savePassword: string;
  readonly needAccount: string;
  readonly haveAccount: string;
  readonly forgotPassword: string;
  readonly resetPassword: string;
  readonly resetSent: string;
  readonly passwordUpdated: string;
  readonly waitingTitle: string;
  readonly waitingCopy: string;
  readonly noPlantsTitle: string;
  readonly noPlantsCopy: string;
  readonly portalTagline: string;
  readonly open: string;
  readonly signOut: string;
  readonly loading: string;
  readonly switchPlant: string;
  readonly configMissing: string;
  readonly sessionExpired: string;
  readonly retry: string;
}

const COMMERCIAL_PERIOD_END_DATE = new Date("2030-01-01T00:00:00");
const EMPTY_GRID_DAYS: readonly GridHistoryDay[] = [];

const i18n = {
  en: {
    all: "All",
    monthly: "Monthly",
    daily: "Daily",
    comparison: "Compare",
    total: "Total",
    totals: "Totals",
    value: "Value",
    gridOn: "On-grid",
    gridOff: "Off-grid",
    gridTimeShare: "Time %",
    gridOutages: "Outages",
    gridOutagesInfo: "About outages",
    gridOutagesExternal: "External: The utility grid stops supplying power.",
    gridOutagesInternal: "Internal: Without voltage stabilizers (AVRs), a voltage protection relay can disconnect one or more phases when voltage is out of range, even while the utility grid is on.",
    gridOutagesSource: "Solaroid records that voltage was lost at the inverter, not what caused it.",
    gridNoData: "No grid observations yet.",
    performance: "Performance",
    monthlyRoiPerformanceTitle: "Selected month's ROI: savings ÷ investment through that month.",
    monthlyPaymentPerformanceTitle: "Selected month's payment ÷ selected month's savings.",
    monthlyConsumptionPerformanceTitle: "Selected month's savings minus payment ÷ selected month's savings.",
    monthlyRangeRoiPerformanceTitle: "Selected months' savings ÷ investment through the end of the selected range.",
    monthlyRangePaymentPerformanceTitle: "Selected months' payment ÷ selected months' savings.",
    monthlyRangeConsumptionPerformanceTitle: "Selected months' savings minus payment ÷ selected months' savings.",
    dailyRoiPerformanceTitle: "Selected day's ROI: savings ÷ investment through that day.",
    dailyPaymentPerformanceTitle: "Selected day's payment ÷ selected day's savings.",
    dailyConsumptionPerformanceTitle: "Selected day's savings minus payment ÷ selected day's savings.",
    dailyRangeRoiPerformanceTitle: "Selected days' savings ÷ investment through the end of the selected range.",
    dailyRangePaymentPerformanceTitle: "Selected days' payment ÷ selected days' savings.",
    dailyRangeConsumptionPerformanceTitle: "Selected days' savings minus payment ÷ selected days' savings.",
    cost: "Cost",
    consumedCostInfo: "Not an amount you owe — it is the money-worth of this consumption, what you would have paid for it. The actual bill is lower by however much solar covered.",
    compareMonths: "Compare months",
    firstMonth: "First month",
    secondMonth: "Second month",
    compareDays: "Compare days",
    firstDay: "First day",
    secondDay: "Second day",
    close: "Close",
    delta: "Delta",
    noDailyData: "No daily data yet",
    updated: "Updated",
    overview: "Overview",
    settings: "Settings",
    switchPlant: "Switch plant",
    searchPlants: "Search plants",
    noPlantsFound: "No plants found",
    language: "Language",
    energy: "Energy",
    finance: "Finance",
    income: "Income",
    financeAndRoi: "Finance",
    data: "Data",
    forecast: "Forecast",
    estimatedForecast: "Projected",
    ofActual: "of actual",
    ofExpected: "of expected",
    ofProjected: "of projected",
    expected: "Expected",
    expectedProduction: "Expected production",
    actual: "Actual",
    actualProduction: "Actual production",
    expectedRoi: "Expected ROI",
    expectedIncome: "Expected income",
    soFar: "So far",
    forecastInfo: "Forecast values use the current month's daylight pace and PVGIS seasonal production data. PVGIS defines the expected monthly shape; recent completed months calibrate it to this plant's actual performance. ROI and income follow the forecast production scale.",
    pvgisInfo: "PVGIS estimates expected solar production from long-term satellite radiation data, not from this year's weather. It models the sun path for the plant location, panel tilt and azimuth, horizon shading, system power, module technology, mounting type, and configured losses. The result is a typical monthly average. Real production can differ because of clouds, fog, snow cover, dust or dirt, temporary shadows, nearby trees or buildings, inverter limits, outages, maintenance, panel degradation, and unusually sunny or gloomy months.",
    pvgisFields: "PV fields",
    power: "Power",
    azimuth: "Azimuth",
    slope: "Slope",
    loss: "Loss",
    losses: "Losses",
    lossesAbout: "About losses",
    lossesMathSource: "For Deye, Solarman estimates losses from the inverter's energy counters. The difference includes the inverter's own consumption and conversion losses.",
    lossesMathFormula: "Losses = energy in − energy out",
    lossesMathIn: "In = PV generation + grid import + battery discharge (+ generator or microinverter input, if metered).",
    lossesMathOut: "Out = measured load + grid export + battery charging.",
    lossesInfo: "This only covers what the inverter can see. Losses beyond its measurement points, for example in downstream cables and connections, may not be included.",
    mounting: "Mounting",
    location: "Location",
    elevation: "Elevation",
    plantComparison: "Plant comparison",
    compareDaily: "Daily",
    compareMonthly: "Monthly",
    activePlant: "current",
    compare: "Compare",
    compareDate: "Date",
    compareMonth: "Month",
    compareYear: "Year",
    comparisonReference: "Reference",
    comparisonNoData: "No data",
    comparisonReadFailed: "Could not load",
    comparisonUnavailable: "No other assigned plants yet. Ask admin to assign another plant for comparison.",
    refresh: "Refresh",
    marketPrices: "Day-ahead market prices",
    cumulative: "Cumulative",
    production: "Production",
    productionAndExport: "Production and export",
    totalProduction: "Total production",
    totalProductionKpi: "Production",
    totalProductionCostInfoDetails: "This hypothetical value treats every produced kWh as sold at its own month's export price after personal income tax and military levy. In USD mode, each month is converted using that month's USD/UAH rate.",
    exported: "export",
    export: "Export",
    exportShare: "% export",
    totalExport: "Total export",
    totalExportKpi: "Export",
    totalExportCostInfoDetails: "The payout is calculated from net exported surplus after the monthly import/export balance, using each month's export price after personal income tax and military levy.",
    latest: "Latest",
    gridImport: "Import",
    totalImportKpi: "Import",
    totalConsumptionCostInfoDetails: "Day and night consumption are priced with each month's corresponding import rates.",
    withoutPlantProjection: "Without plant and inverter",
    inverterLossesRemoved: "Inverter losses removed",
    projectedConsumption: "Projected consumption",
    amountDue: "Amount due",
    solarCoverage: "Solar",
    net: "Net",
    netPayment: "Net payment",
    totalNetPayment: "Total net payment",
    totalNetPaymentKpi: "Net payment",
    electricityCostWithoutSolar: "Electricity cost without solar",
    formulaInputs: "Inputs",
    importPrices: "Import prices",
    exportPriceInput: "Export prices",
    after: "After",
    usdRate: "USD/UAH rate",
    taxes: "Taxes",
    dayCost: "Day cost",
    nightCost: "Night cost",
    electricHeatingTier: "Electric heating tier",
    regularTier: "Regular tier",
    electricHeatingThreshold: "Electric heating threshold",
    exportedOffset: "Export offset",
    beforeCommercialDate: "Before commercial date",
    fromCommercialDate: "From commercial date",
    remainingImport: "Remaining import",
    netSurplus: "Net surplus",
    exportUnpaid: "Export is unpaid before the commercial date",
    netPaymentIntro: "Net payment is the cash result after import and export are compared.",
    importExceedsExport: "When import exceeds export",
    exportExceedsImport: "When export exceeds import",
    exportOffsetsImport: "Export offsets import first. Day and night follow the import split.",
    netPaymentImportEnergyFormula: "= import - export",
    netPaymentImportDayFormula: "= day remainder × day price",
    netPaymentImportNightFormula: "= night remainder × night price",
    netPaymentImportMoneyFormula: "= -(day charge + night charge)",
    netPaymentExportEnergyFormula: "= export - import",
    netSurplusKeepsSplit: "The surplus keeps its day and night split.",
    netPaymentExportDayFormula: "= day surplus × net day export price",
    netPaymentExportNightFormula: "= night surplus × net night export price",
    netPaymentExportMoneyFormula: "= day payout + night payout",
    netPaymentTierInfo: "The electric-heating limit may split remaining import between reduced and regular prices.",
    preCommercialPaymentInfo: "Export is unpaid. It does not offset import.",
    preCommercialDayFormula: "= day import × day price",
    preCommercialNightFormula: "= night import × night price",
    preCommercialPaymentFormula: "= -(day charge + night charge)",
    transitionPaymentInfo: "In a transition month, days before and after the commercial date are calculated separately.",
    netPaymentRoiHint: "For the full calculation of a row's net payment, open the info button in that row's ROI cell.",
    highlightRelatedValue: "Highlight related values",
    netPaymentInfo: "UAH totals are summed directly. In USD mode, each month is converted using that month's USD/UAH rate, then those converted values are summed. It is not the UAH total divided by the latest rate.",
    usdRateInfo: "Monthly USD/UAH is the latest daily USD/UAH rate stored for that month. If a month has no daily rates, the dashboard uses the manually stored monthly USD/UAH fallback.",
    importPriceInfo: "Import prices are shown as day / night. Day is the rate from 7 AM to 11 PM; night is the rate from 11 PM to 7 AM.",
    roiIntro: "ROI is money recovered during the period.",
    roiDayCostFormula: "= day consumption × day price",
    roiNightCostFormula: "= night consumption × night price",
    roiCostFormula: "= day cost + night cost",
    roiFormula: "= cost without solar + net payment",
    roiImportEffect: "Net payment is negative. It reduces ROI.",
    roiExportEffect: "Net payment is positive. It increases ROI.",
    roiPreCommercialInfo: "Before the commercial date, ROI comes from solar electricity used by the home.",
    roiTierInfo: "The electric-heating limit splits consumption between reduced and regular prices.",
    savings: "Savings",
    consumption: "Consumption",
    plantWorks: "Plant works",
    plantInformation: "Plant information",
    sinceLaunch: "since",
    date: "Date",
    amount: "Amount",
    launchDate: "Launch date",
    plantAge: "Plant age",
    commercialDate: "Commercial date",
    commercialEndDate: "Commercial end",
    plantWorksInfo: "Paid commercial export runs from the commercial date until the commercial period end. After that, net billing is expected: export money becomes a virtual balance, and kWh prices will vary by hour instead of using one fixed payout rate.",
    investmentRecovered: "investment recovered",
    recoverableByCommercialEnd: "Possible ROI by commercial period end",
    pvgisAdjustedForecast: "PVGIS-adjusted forecast",
    commercialRecoveryCalcInfo: "Forecast uses annual production, an assumed 17 MWh of annual consumption, current tariff rules, and monthly exchange rates. Before the commercial date, only self-consumption counts. During the commercial period, surplus is paid. After it ends, seasonal surplus offsets later imports within that annual consumption. Surplus has no cash payout.",
    commercialRecoveryHistoryCalcInfo: "Forecast uses annual production, annualized consumption from stored history, current tariff rules, and monthly exchange rates. Before the commercial date, only self-consumption counts. During the commercial period, surplus is paid. After it ends, seasonal surplus offsets later imports within the annual consumption. Surplus has no cash payout.",
    nonCommercialRecoveryCalcInfo: "Forecast uses annual production, an assumed 17 MWh of annual consumption, current import prices, and monthly exchange rates. Recovery comes only from solar electricity used by the home. Export has no cash value.",
    nonCommercialRecoveryHistoryCalcInfo: "Forecast uses annual production, annualized consumption from stored history, current import prices, and monthly exchange rates. Recovery comes only from solar electricity used by the home. Export has no cash value.",
    solarSelfConsumptionHistoryInfo: "Onsite solar use follows measured day/night use, bounded by each month's projected generation and household consumption. Savings are the difference between the household bill without solar and the remaining-import bill.",
    solarSelfConsumptionUpperBoundInfo: "No usable self-consumption history yet. Forecast assumes the maximum possible onsite use, bounded by each month's generation and household consumption. Actual savings may be lower.",
    annualProduction: "Annual production",
    annualConsumption: "Annual consumption",
    annualSurplus: "Annual surplus",
    commercialPeriod: "Commercial period",
    commercialPeriodRange: "Commercial period from {from} to {to}.",
    paybackForecast: "Payback forecast",
    paybackDate: "Date",
    totalPaybackTime: "Total time",
    remainingPaybackTime: "Time left",
    productionSource: "Source",
    pvgisSource: "PVGIS, no closed years yet",
    pvgisAdjustedSource: "PVGIS × normalized all-history performance",
    invalidPvHistory: "PV configuration history is invalid. Actual data remains available; expectations and forecasts are disabled.",
    modules: "Modules",
    capacity: "Capacity",
    capacityTransition: "Capacity transition",
    allTimeDataSource: "all time data",
    closedYearSource: "1 closed year",
    closedYearAverageSource: "closed year average",
    actualFallbackSource: "actual rows fallback",
    consumptionValue: "Value",
    surplusValue: "Payout",
    noCashPayout: "No cash payout after commercial period end",
    expectedPaidExport: "Expected paid export",
    expectedSelfConsumption: "Expected self-consumption",
    expectedPostCommercialSelfConsumption: "Post-commercial self-consumption",
    projectedRoiDate: "Projected ROI date",
    postCommercialNetBilling: "Post-commercial net billing",
    investmentInfo: "The initial investment uses the launch-month USD/UAH rate. Each additional spending uses its own month's rate. Additional spending affects payback from that month onward but does not change operational monthly ROI.",
    investmentDetailsSection: "Investment breakdown",
    detailsAction: "Details",
    initialInvestment: "Initial investment",
    damageReplacement: "Damage replacement",
    improvement: "Improvement",
    capacityReduction: "Capacity reduction",
    capacityRestoration: "Capacity restoration",
    capacityImprovement: "Capacity improvement",
    capacityChange: "Capacity change",
    expenses: "Expenses",
    payback: "Payback",
    investmentRecovery: "Investment recovery",
    investmentRecoveryAt: "ROI at",
    investmentRecoveryForecast: "Return of investment",
    recovered: "Recovered",
    of: "of",
    remaining: "remaining",
    addInvestment: "Add investment cost",
    investmentHelp: "Set the installed system cost to turn monthly ROI into a payback projection.",
    investment: "Investment",
    importMix: "Import",
    consumptionMix: "Consumption",
    utilityMeter: "Utility meter",
    dashboardValues: "Dashboard",
    meterValues: "Meter",
    zone: "Zone",
    meterWindow: "Import/export deltas are computed from utility meter values in the window between {previous} and {current}.",
    usedForCalculations: "Meter values are distributed across existing daily rows before monthly calculations. The adjustment is even while no day goes below zero; otherwise it is proportional to the original daily values.",
    electricityPayment: "Electricity payment",
    payment: "Payment",
    table: "Data table",
    whatIf: "What if",
    whatIfNetExport: "Export, net",
    whatIfImportDay: "Import, day",
    whatIfImportNight: "Import, night",
    whatIfUsdRate: "USD/UAH rate",
    whatIfUnavailable: "No positive export baseline to scale",
    original: "Original",
    apply: "Apply",
    reset: "Reset",
    resetAll: "Reset all",
    filterMonth: "Filter month",
    range: "Range",
    currentMonth: "Current month",
    from: "From",
    to: "To",
    allMonths: "All available months",
    allDays: "All available days",
    allYears: "All years",
    month: "Month",
    import: "Import",
    consumed: "Consumed",
    balance: "Balance",
    roi: "ROI",
    exportPrice: "Export price",
    netExport: "Export",
    grossExportPrice: "Before taxes",
    netExportPrice: "After taxes",
    personalIncomeTax: "Personal income tax",
    militaryTax: "Military",
    importDay: "Import/day",
    importNight: "Import/night",
    consumedDay: "Consumed/day",
    consumedNight: "Consumed/night",
    day: "Day",
    tableDay: "Day",
    night: "Night",
    sourceWarning: "Data fetch failed. Check Supabase access, plant id, and read policies.",
    currency: "Currency",
    documents: "Documents",
    greenTariffReceipt: "Green tariff receipt",
    openGreenTariffReceipt: "Open green tariff receipt",
    documentMissing: "No document",
    documentOpenFailed: "Document could not be opened.",
    documentLoading: "Loading document...",
    backToDocuments: "Back to documents",
    viewDocument: "View",
    viewReceiptDetails: "Details",
    receiptDetails: "Receipt details",
    receiptReconciliation: "Reconciliation",
    receiptData: "Receipt data",
    receiptSummary: "Receipt summary",
    receiptNetPayout: "Net payout",
    receiptPayableEnergy: "Supplier payable",
    receiptWithheldTaxes: "Withheld taxes",
    receiptEffectiveNetRate: "Effective net rate",
    receiptGridEnergy: "Grid energy",
    receiptPayableBalance: "Payable balance",
    receiptConsumer: "Consumer",
    receiptSupplier: "Supplier",
    receiptSettlement: "Settlement",
    receiptTaxes: "Taxes",
    receiptValues: "Receipt",
    solaroidValues: "Solaroid",
    receiptEnergyFromMeter: "Solaroid values use the utility-meter readings applied to this month.",
    receiptEnergyFromHa: "Solaroid values use the Home Assistant telemetry available for this month.",
    receiptArithmetic: "Receipt arithmetic",
    receiptPrinted: "Printed",
    receiptCalculated: "Calculated",
    receiptSupplierPurchaseEnergy: "Supplier payable vs purchase energy",
    receiptGreenTariffAmount: "Green tariff amount",
    receiptWeightedPriceAmount: "Weighted-price amount",
    receiptGrossAmount: "Gross vs purchase amounts",
    receiptNetAmount: "Net after withheld taxes",
    receiptDerived: "Derived values",
    receiptEffectiveGrossRate: "Effective gross rate",
    receiptWithheldTaxRate: "Withheld tax rate",
    reportDocument: "Document",
    reportAccount: "Account",
    reportEic: "EIC",
    reportActDate: "Act date",
    reportEnergy: "Energy",
    reportGridImport: "Grid import",
    reportGridExport: "Grid export",
    reportConsumerPayable: "Consumer payable",
    reportSupplierPayable: "Supplier payable",
    reportPurchase: "Purchase",
    reportGreenTariff: "Green tariff",
    reportWeightedPrice: "Weighted price",
    reportQuantity: "Energy",
    reportPrice: "Price",
    reportAmount: "Amount",
    reportPayment: "Payment",
    reportGross: "Gross",
    reportPersonalIncomeTax: "Personal income tax",
    reportMilitaryLevy: "Military levy",
    reportNet: "Net",
    kopPerKwh: "kop/kWh",
    page: "Page",
    tapBar: "Tap a bar to inspect the value",
    tapBarOrDot: "Tap a bar or dot to inspect the value",
  },
  uk: {
    all: "Усі",
    monthly: "Місяці",
    daily: "Дні",
    comparison: "Порівняти",
    total: "Разом",
    totals: "Підсумки",
    value: "Значення",
    gridOn: "З мережею",
    gridOff: "Без мережі",
    gridTimeShare: "% часу",
    gridOutages: "Відключення",
    gridOutagesInfo: "Про відключення",
    gridOutagesExternal: "Зовнішнє: Зникло живлення від електромережі.",
    gridOutagesInternal: "Внутрішнє: Якщо немає стабілізаторів, реле контролю напруги може відключити одну або кілька фаз, коли напруга виходить за допустимі межі. При цьому зовнішня мережа може працювати.",
    gridOutagesSource: "Solaroid фіксує зникнення напруги на вході інвертора, але не визначає його причину.",
    gridNoData: "Даних про мережу ще немає.",
    performance: "Показник",
    monthlyRoiPerformanceTitle: "ПІ вибраного місяця: заощадження ÷ інвестиції станом на цей місяць.",
    monthlyPaymentPerformanceTitle: "Виплата за вибраний місяць ÷ заощадження за вибраний місяць.",
    monthlyConsumptionPerformanceTitle: "Заощадження мінус виплата за вибраний місяць ÷ заощадження за вибраний місяць.",
    monthlyRangeRoiPerformanceTitle: "Заощадження за вибрані місяці ÷ інвестиції станом на кінець вибраного діапазону.",
    monthlyRangePaymentPerformanceTitle: "Виплати за вибрані місяці ÷ заощадження за вибрані місяці.",
    monthlyRangeConsumptionPerformanceTitle: "Заощадження мінус виплати за вибрані місяці ÷ заощадження за вибрані місяці.",
    dailyRoiPerformanceTitle: "ПІ вибраного дня: заощадження ÷ інвестиції станом на цей день.",
    dailyPaymentPerformanceTitle: "Виплата за вибраний день ÷ заощадження за вибраний день.",
    dailyConsumptionPerformanceTitle: "Заощадження мінус виплата за вибраний день ÷ заощадження за вибраний день.",
    dailyRangeRoiPerformanceTitle: "Заощадження за вибрані дні ÷ інвестиції станом на кінець вибраного діапазону.",
    dailyRangePaymentPerformanceTitle: "Виплати за вибрані дні ÷ заощадження за вибрані дні.",
    dailyRangeConsumptionPerformanceTitle: "Заощадження мінус виплати за вибрані дні ÷ заощадження за вибрані дні.",
    cost: "Вартість",
    consumedCostInfo: "Це не сума до сплати — це грошовий еквівалент цього споживання: скільки б за нього довелося заплатити. Фактичний рахунок менший на суму, яку покрила сонячна генерація.",
    compareMonths: "Порівняти місяці",
    firstMonth: "Перший місяць",
    secondMonth: "Другий місяць",
    compareDays: "Порівняти дні",
    firstDay: "Перший день",
    secondDay: "Другий день",
    close: "Закрити",
    delta: "Різниця",
    noDailyData: "Денних даних ще немає",
    updated: "Оновлено",
    overview: "Огляд",
    settings: "Налаштування",
    switchPlant: "Змінити станцію",
    searchPlants: "Пошук станцій",
    noPlantsFound: "Станцій не знайдено",
    language: "Мова",
    energy: "Енергія",
    finance: "Фінанси",
    income: "Дохід",
    financeAndRoi: "Фінанси",
    data: "Дані",
    forecast: "Прогноз",
    estimatedForecast: "Прогноз",
    ofActual: "від факту",
    ofExpected: "від очікуваного",
    ofProjected: "від прогнозу",
    expected: "Очікувано",
    expectedProduction: "Очікувана генерація",
    actual: "Факт",
    actualProduction: "Фактична генерація",
    expectedRoi: "Очікуване ПІ",
    expectedIncome: "Очікуваний дохід",
    soFar: "Зараз",
    forecastInfo: "Прогноз використовує поточний темп світлового дня та сезонні дані PVGIS. PVGIS визначає очікувану форму місяця, а останні завершені місяці коригують її під фактичну роботу цієї станції. ПІ та дохід ідуть за масштабом прогнозованої генерації.",
    pvgisInfo: "PVGIS рахує очікувану генерацію за довгостроковими супутниковими даними сонячної радіації, а не за погодою саме цього року. Він моделює шлях сонця для локації станції, нахил і азимут панелей, горизонт, потужність системи, тип модуля, монтаж і задані втрати. Результат — типовий середній місяць. Фактична генерація може відрізнятись через хмари, туман, сніг на панелях, пил чи бруд, тимчасові тіні, дерева або будівлі поруч, обмеження інвертора, відключення, обслуговування, деградацію панелей і нетипово сонячні чи похмурі місяці.",
    pvgisFields: "Фотоелектричні поля",
    power: "Потужність",
    azimuth: "Азимут",
    slope: "Нахил",
    loss: "Втрати",
    losses: "Втрати",
    lossesAbout: "Про втрати",
    lossesMathSource: "Для Deye інтеграція Solarman оцінює втрати за лічильниками інвертора. Різниця включає власне споживання інвертора та втрати на перетворення енергії.",
    lossesMathFormula: "Втрати = енергія на вході − енергія на виході",
    lossesMathIn: "Вхід = сонячна генерація + імпорт з мережі + розряд акумулятора (+ енергія від генератора чи мікроінвертора, якщо її вимірюють).",
    lossesMathOut: "Вихід = виміряне споживання + експорт у мережу + заряд акумулятора.",
    lossesInfo: "Це лише те, що бачить інвертор. Втрати за межами його точок вимірювання, наприклад у кабелях і з'єднаннях далі по лінії, можуть не враховуватися.",
    mounting: "Монтаж",
    location: "Локація",
    elevation: "Висота",
    plantComparison: "Порівняння станцій",
    compareDaily: "Дні",
    compareMonthly: "Місяці",
    activePlant: "поточна",
    compare: "Порівняти",
    compareDate: "Дата",
    compareMonth: "Місяць",
    compareYear: "Рік",
    comparisonReference: "База",
    comparisonNoData: "Немає даних",
    comparisonReadFailed: "Не завантажено",
    comparisonUnavailable: "Інші станції ще не привязані. Попросіть адміна додати ще одну станцію для порівняння.",
    refresh: "Оновити",
    marketPrices: "Ринок на добу наперед",
    cumulative: "Сумарно",
    production: "Генерація",
    productionAndExport: "Генерація та експорт",
    totalProduction: "Загальна генерація",
    totalProductionKpi: "Генерація",
    totalProductionCostInfoDetails: "Це умовне значення рахує кожну згенеровану кВт·г як продану за ціною експорту свого місяця після ПДФО і військового збору. У режимі USD кожен місяць конвертується за його курсом USD/UAH.",
    exported: "експорт",
    export: "Експорт",
    exportShare: "% експорту",
    totalExport: "Загальний експорт",
    totalExportKpi: "Експорт",
    totalExportCostInfoDetails: "Виплата рахується з чистого експортного надлишку після місячного балансу імпорту/експорту, за ціною експорту кожного місяця після ПДФО і військового збору.",
    latest: "Останнє",
    gridImport: "Імпорт",
    totalImportKpi: "Імпорт",
    totalConsumptionCostInfoDetails: "Денне та нічне споживання рахуються за відповідними тарифами імпорту кожного місяця.",
    withoutPlantProjection: "Без станції та інвертора",
    inverterLossesRemoved: "Вилучені втрати інвертора",
    projectedConsumption: "Розрахункове споживання",
    amountDue: "До сплати",
    solarCoverage: "З сонця",
    net: "Баланс",
    netPayment: "Баланс оплати",
    totalNetPayment: "Загальний баланс оплати",
    totalNetPaymentKpi: "Баланс оплати",
    electricityCostWithoutSolar: "Вартість електрики без сонця",
    formulaInputs: "Вхідні дані",
    importPrices: "Ціни на імпорт",
    exportPriceInput: "Ціни експорту",
    after: "Після",
    usdRate: "Курс USD/UAH",
    taxes: "Податки",
    dayCost: "Вартість дня",
    nightCost: "Вартість ночі",
    electricHeatingTier: "Тариф електроопалення",
    regularTier: "Звичайний тариф",
    electricHeatingThreshold: "Ліміт електроопалення",
    exportedOffset: "Покриття експортом",
    beforeCommercialDate: "До комерційної дати",
    fromCommercialDate: "З комерційної дати",
    remainingImport: "Залишок імпорту",
    netSurplus: "Чистий надлишок",
    exportUnpaid: "До комерційної дати експорт не оплачується",
    netPaymentIntro: "Баланс оплати — грошовий результат після порівняння імпорту й експорту.",
    importExceedsExport: "Коли імпорт більший за експорт",
    exportExceedsImport: "Коли експорт більший за імпорт",
    exportOffsetsImport: "Експорт спочатку покриває імпорт. День і ніч мають ті самі частки, що й імпорт.",
    netPaymentImportEnergyFormula: "= імпорт - експорт",
    netPaymentImportDayFormula: "= денний залишок × денний тариф",
    netPaymentImportNightFormula: "= нічний залишок × нічний тариф",
    netPaymentImportMoneyFormula: "= -(день + ніч)",
    netPaymentExportEnergyFormula: "= експорт - імпорт",
    netSurplusKeepsSplit: "Надлишок зберігає поділ на день і ніч.",
    netPaymentExportDayFormula: "= денний надлишок × чиста денна ціна експорту",
    netPaymentExportNightFormula: "= нічний надлишок × чиста нічна ціна експорту",
    netPaymentExportMoneyFormula: "= денна виплата + нічна виплата",
    netPaymentTierInfo: "Ліміт електроопалення може ділити залишок імпорту між пільговим і звичайним тарифами.",
    preCommercialPaymentInfo: "Експорт не оплачується. Він не покриває імпорт.",
    preCommercialDayFormula: "= денний імпорт × денний тариф",
    preCommercialNightFormula: "= нічний імпорт × нічний тариф",
    preCommercialPaymentFormula: "= -(день + ніч)",
    transitionPaymentInfo: "У перехідному місяці дні до і після комерційної дати рахуються окремо.",
    netPaymentRoiHint: "Щоб переглянути повний розрахунок балансу оплати за рядок, відкрийте інформацію у клітинці ПІ цього рядка.",
    highlightRelatedValue: "Підсвітити повʼязані значення",
    netPaymentInfo: "Суми в гривнях додаються напряму. У режимі USD кожен місяць конвертується за його курсом, а потім конвертовані значення додаються. Це не сума в гривнях, поділена на останній курс.",
    usdRateInfo: "Місячний курс USD/UAH — це останній денний курс USD/UAH, збережений за цей місяць. Якщо в місяці немає денних курсів, дашборд використовує вручну збережений місячний резервний курс USD/UAH.",
    importPriceInfo: "Ціни імпорту показані як день / ніч. День — тариф з 7:00 до 23:00; ніч — тариф з 23:00 до 7:00.",
    roiIntro: "ПІ — сума, повернена за період.",
    roiDayCostFormula: "= денне споживання × денний тариф",
    roiNightCostFormula: "= нічне споживання × нічний тариф",
    roiCostFormula: "= вартість дня + вартість ночі",
    roiFormula: "= вартість без сонця + баланс оплати",
    roiImportEffect: "Баланс оплати відʼємний. Він зменшує ПІ.",
    roiExportEffect: "Баланс оплати додатний. Він збільшує ПІ.",
    roiPreCommercialInfo: "До комерційної дати ПІ дає сонячна електроенергія, використана вдома.",
    roiTierInfo: "Ліміт електроопалення ділить споживання між пільговим і звичайним тарифами.",
    savings: "Економія",
    consumption: "Споживання",
    plantWorks: "Станція працює",
    plantInformation: "Інформація про станцію",
    sinceLaunch: "з",
    date: "Дата",
    amount: "Сума",
    launchDate: "Дата запуску",
    plantAge: "Вік станції",
    commercialDate: "Комерційна дата",
    commercialEndDate: "Кінець комерції",
    plantWorksInfo: "Оплачений комерційний експорт діє з комерційної дати до кінця комерційного періоду. Після цього очікується net billing: гроші за експорт стають віртуальним балансом, а ціна кВт·г змінюватиметься щогодини замість фіксованої ставки виплати.",
    investmentRecovered: "інвестиції повернуто",
    recoverableByCommercialEnd: "Можливе ПІ до кінця комерційного періоду",
    pvgisAdjustedForecast: "прогноз з урахуванням PVGIS",
    commercialRecoveryCalcInfo: "Прогноз використовує річну генерацію, припущення про 17 МВт·г річного споживання, поточні правила тарифів і місячні курси. До комерційної дати враховується лише власне споживання. У комерційний період надлишок оплачується. Після його завершення сезонний надлишок покриває пізніший імпорт у межах цього річного споживання. Грошової виплати за надлишок немає.",
    commercialRecoveryHistoryCalcInfo: "Прогноз використовує річну генерацію, річне споживання за збереженою історією, поточні правила тарифів і місячні курси. До комерційної дати враховується лише власне споживання. У комерційний період надлишок оплачується. Після його завершення сезонний надлишок покриває пізніший імпорт у межах річного споживання. Грошової виплати за надлишок немає.",
    nonCommercialRecoveryCalcInfo: "Прогноз використовує річну генерацію, припущення про 17 МВт·г річного споживання, поточні ціни імпорту й місячні курси. Повернення дає лише сонячна електроенергія, використана вдома. Експорт не має грошової вартості.",
    nonCommercialRecoveryHistoryCalcInfo: "Прогноз використовує річну генерацію, річне споживання за збереженою історією, поточні ціни імпорту й місячні курси. Повернення дає лише сонячна електроенергія, використана вдома. Експорт не має грошової вартості.",
    solarSelfConsumptionHistoryInfo: "Власне споживання сонячної енергії спирається на виміряний розподіл дня й ночі. Воно обмежене прогнозованою генерацією та споживанням дому за кожен місяць. Економія — різниця між рахунком без сонця й рахунком за залишковий імпорт.",
    solarSelfConsumptionUpperBoundInfo: "Ще немає придатної історії власного споживання. Прогноз припускає максимально можливе використання сонячної енергії вдома, обмежене місячною генерацією та споживанням. Фактична економія може бути меншою.",
    annualProduction: "Річна генерація",
    annualConsumption: "Річне споживання",
    annualSurplus: "Річний надлишок",
    commercialPeriod: "Комерційний період",
    commercialPeriodRange: "Комерційний період з {from} до {to}.",
    paybackForecast: "Прогноз окупності",
    paybackDate: "Дата",
    totalPaybackTime: "Усього",
    remainingPaybackTime: "Залишилось",
    productionSource: "Джерело",
    pvgisSource: "PVGIS, ще немає закритих років",
    pvgisAdjustedSource: "PVGIS × нормалізована ефективність за всю історію",
    invalidPvHistory: "Історія конфігурації ФЕС некоректна. Фактичні дані доступні; очікування та прогнози вимкнено.",
    modules: "Модулі",
    capacity: "Потужність",
    capacityTransition: "Зміна потужності",
    allTimeDataSource: "всі дані",
    closedYearSource: "1 закритий рік",
    closedYearAverageSource: "середнє закритих років",
    actualFallbackSource: "резерв з фактичних рядків",
    consumptionValue: "Вартість",
    surplusValue: "Виплата",
    noCashPayout: "Після кінця комерційного періоду грошової виплати немає",
    expectedPaidExport: "Очікуваний оплачений експорт",
    expectedSelfConsumption: "Очікуване власне споживання",
    expectedPostCommercialSelfConsumption: "Власне споживання після комерційного періоду",
    projectedRoiDate: "Прогнозована дата ПІ",
    postCommercialNetBilling: "Net billing після комерційного періоду",
    investmentInfo: "Початкова інвестиція використовує курс USD/UAH місяця запуску. Кожна додаткова витрата використовує курс свого місяця. Додаткові витрати впливають на окупність з цього місяця, але не змінюють операційне місячне ПІ.",
    investmentDetailsSection: "Складові інвестицій",
    detailsAction: "Деталі",
    initialInvestment: "Початкова інвестиція",
    damageReplacement: "Заміна пошкодженого обладнання",
    improvement: "Покращення",
    capacityReduction: "Зменшення потужності",
    capacityRestoration: "Відновлення потужності",
    capacityImprovement: "Збільшення потужності",
    capacityChange: "Зміна потужності",
    expenses: "Витрати",
    payback: "Окупність",
    investmentRecovery: "Повернення інвестицій",
    investmentRecoveryAt: "ПІ",
    investmentRecoveryForecast: "Повернення інвестицій",
    recovered: "Повернуто",
    of: "з",
    remaining: "залишилось",
    addInvestment: "Додайте вартість станції",
    investmentHelp: "Вкажіть вартість системи, щоб бачити прогноз окупності.",
    investment: "Інвестиція",
    importMix: "Імпорт",
    consumptionMix: "Споживання",
    utilityMeter: "Покази лічильника",
    dashboardValues: "Дашборд",
    meterValues: "Лічильник",
    zone: "Зона",
    meterWindow: "Різниця імпорту/експорту рахується з показів лічильника у вікні між {previous} і {current}.",
    usedForCalculations: "Покази лічильника розподіляються по наявних денних рядках перед місячними розрахунками. Корекція рівномірна, доки жоден день не йде нижче нуля; інакше вона пропорційна початковим денним значенням.",
    electricityPayment: "Оплата електрики",
    payment: "Оплата",
    table: "Таблиця даних",
    whatIf: "Що, якби",
    whatIfNetExport: "Експорт, після податків",
    whatIfImportDay: "Імпорт, день",
    whatIfImportNight: "Імпорт, ніч",
    whatIfUsdRate: "Курс USD/UAH",
    whatIfUnavailable: "Немає додатної базової ціни експорту для масштабування",
    original: "Початково",
    apply: "Застосувати",
    reset: "Скинути",
    resetAll: "Скинути все",
    filterMonth: "Фільтр місяця",
    range: "Діапазон",
    currentMonth: "Поточний місяць",
    from: "З",
    to: "До",
    allMonths: "Усі доступні місяці",
    allDays: "Усі доступні дні",
    allYears: "Усі роки",
    month: "Місяць",
    import: "Імпорт",
    consumed: "Спожито",
    balance: "Баланс",
    roi: "ПІ",
    exportPrice: "Ціна експорту",
    netExport: "Експорт",
    grossExportPrice: "До податків",
    netExportPrice: "Після податків",
    personalIncomeTax: "ПДФО",
    militaryTax: "Військовий збір",
    importDay: "Імпорт/день",
    importNight: "Імпорт/ніч",
    consumedDay: "Спожито/день",
    consumedNight: "Спожито/ніч",
    day: "День",
    tableDay: "День",
    night: "Ніч",
    sourceWarning: "Не вдалось завантажити дані. Перевірте доступ до Supabase, id станції та політики читання.",
    currency: "Валюта",
    documents: "Документи",
    greenTariffReceipt: "Акт за зеленим тарифом",
    openGreenTariffReceipt: "Відкрити акт за зеленим тарифом",
    documentMissing: "Документа немає",
    documentOpenFailed: "Не вдалося відкрити документ.",
    documentLoading: "Завантаження документа...",
    backToDocuments: "Назад до документів",
    viewDocument: "Переглянути",
    viewReceiptDetails: "Дані",
    receiptDetails: "Дані акта",
    receiptReconciliation: "Звірка",
    receiptData: "Дані акта",
    receiptSummary: "Підсумок акта",
    receiptNetPayout: "До виплати",
    receiptPayableEnergy: "До оплати постачальником",
    receiptWithheldTaxes: "Утримано податків",
    receiptEffectiveNetRate: "Ефективна чиста ціна",
    receiptGridEnergy: "Обмін з мережею",
    receiptPayableBalance: "Баланс до оплати",
    receiptConsumer: "Споживач",
    receiptSupplier: "Постачальник",
    receiptSettlement: "Розрахунок",
    receiptTaxes: "Податки",
    receiptValues: "Акт",
    solaroidValues: "Solaroid",
    receiptEnergyFromMeter: "Значення Solaroid взято з показів лічильника, застосованих до цього місяця.",
    receiptEnergyFromHa: "Значення Solaroid взято з телеметрії Home Assistant, доступної за цей місяць.",
    receiptArithmetic: "Арифметика акта",
    receiptPrinted: "Надруковано",
    receiptCalculated: "Розраховано",
    receiptSupplierPurchaseEnergy: "До оплати постачальником і обсяг купівлі",
    receiptGreenTariffAmount: "Сума за зеленим тарифом",
    receiptWeightedPriceAmount: "Сума за середньозваженою ціною",
    receiptGrossAmount: "Нараховано і суми купівлі",
    receiptNetAmount: "До виплати після податків",
    receiptDerived: "Похідні значення",
    receiptEffectiveGrossRate: "Ефективна ціна до податків",
    receiptWithheldTaxRate: "Частка утриманих податків",
    reportDocument: "Документ",
    reportAccount: "Особовий рахунок",
    reportEic: "EIC",
    reportActDate: "Дата акта",
    reportEnergy: "Енергія",
    reportGridImport: "Імпорт з мережі",
    reportGridExport: "Експорт у мережу",
    reportConsumerPayable: "До оплати споживачем",
    reportSupplierPayable: "До оплати постачальником",
    reportPurchase: "Купівля",
    reportGreenTariff: "Зелений тариф",
    reportWeightedPrice: "Середньозважена ціна",
    reportQuantity: "Обсяг",
    reportPrice: "Ціна",
    reportAmount: "Сума",
    reportPayment: "Оплата",
    reportGross: "Нараховано",
    reportPersonalIncomeTax: "ПДФО",
    reportMilitaryLevy: "Військовий збір",
    reportNet: "До виплати",
    kopPerKwh: "коп/кВт·г",
    page: "Сторінка",
    tapBar: "Торкніться стовпчика, щоб побачити значення",
    tapBarOrDot: "Торкніться стовпчика або точки, щоб побачити значення",
  },
} satisfies Record<Lang, Record<string, string>>;

const LANGUAGE_STORAGE_KEY = "solaroid.lang";
const PORTAL_SESSION_KEY = "solaroid.portal.session";
const TOKEN_REFRESH_WINDOW_SECONDS = 90;
const DEFAULT_LANG: Lang = langFromQuery() ?? storedLang() ?? langFromNavigator() ?? "en";
const LanguageContext = React.createContext<Lang>(DEFAULT_LANG);
const portalCopy: Record<Lang, PortalCopy> = {
  en: {
    brand: "Solaroid",
    signIn: "Sign in",
    signUp: "Sign up",
    email: "Email",
    password: "Password",
    newPassword: "New password",
    enter: "Open dashboard",
    create: "Create account",
    savePassword: "Save password",
    needAccount: "Need access?",
    haveAccount: "Already approved?",
    forgotPassword: "Forgot password?",
    resetPassword: "Reset password",
    resetSent: "Password reset link sent. Check your email.",
    passwordUpdated: "Password updated. Opening dashboard.",
    waitingTitle: "Waiting for approval",
    waitingCopy: "Your account exists, but access opens after manual confirmation and plant assignment.",
    noPlantsTitle: "No plants assigned",
    noPlantsCopy: "Account is approved. Ask admin to assign at least one plant.",
    portalTagline: "Private solar ROI cockpit for production, tariffs, payback, and plant access.",
    open: "Open",
    signOut: "Sign out",
    loading: "Loading",
    switchPlant: "Switch plant",
    configMissing: "Portal config is missing.",
    sessionExpired: "Session expired. Sign in again.",
    retry: "Retry",
  },
  uk: {
    brand: "Solaroid",
    signIn: "Увійти",
    signUp: "Створити аккаунт",
    email: "Email",
    password: "Пароль",
    newPassword: "Новий пароль",
    enter: "Відкрити дашборд",
    create: "Створити акаунт",
    savePassword: "Зберегти пароль",
    needAccount: "Потрібен доступ?",
    haveAccount: "Доступ уже є?",
    forgotPassword: "Забули пароль?",
    resetPassword: "Скинути пароль",
    resetSent: "Посилання для скидання пароля надіслано. Перевірте email.",
    passwordUpdated: "Пароль оновлено. Відкриваємо дашборд.",
    waitingTitle: "Очікує підтвердження",
    waitingCopy: "Акаунт створено, але доступ відкриється після ручного підтвердження та привязки станції.",
    noPlantsTitle: "Станції не привязані",
    noPlantsCopy: "Акаунт підтверджено. Попросіть адміна привязати хоча б одну станцію.",
    portalTagline: "Приватний дашборд для генерації, тарифів, окупності та доступу до станцій.",
    open: "Відкрити",
    signOut: "Вийти",
    loading: "Завантаження",
    switchPlant: "Змінити станцію",
    configMissing: "Немає конфігурації порталу.",
    sessionExpired: "Сесію завершено. Увійдіть ще раз.",
    retry: "Повторити",
  },
};

const colors = {
  amber: "#e4a11b",
  gold: "#f5c451",
  green: "#18956f",
  mint: "#74c7a6",
  blue: "#3175c7",
  indigo: "#6266c9",
  orange: "#d8732f",
  rose: "#c95b5b",
  ink: "currentColor",
  grid: "#d9dee5",
};

function langFromQuery(): Lang | undefined {
  if (typeof window === "undefined") return undefined;
  const lang = new URLSearchParams(window.location.search).get("lang");
  return lang === "uk" || lang === "en" ? lang : undefined;
}

function langFromNavigator(): Lang | undefined {
  if (typeof navigator === "undefined") return undefined;
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
  const lang = languages
    .map((lang) => lang.toLowerCase())
    .find((lang) => lang.startsWith("uk") || lang.startsWith("ru") || lang.startsWith("en"));
  if (!lang) return undefined;
  return lang.startsWith("uk") || lang.startsWith("ru") ? "uk" : "en";
}

function storedLang(): Lang | undefined {
  if (typeof window === "undefined") return undefined;
  const lang = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
  return lang === "uk" || lang === "en" ? lang : undefined;
}

function useLanguage() {
  return React.useContext(LanguageContext);
}

function dateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatNumber(value: number, maximumFractionDigits = 2, minimumFractionDigits = 0) {
  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits,
    minimumFractionDigits,
  }).format(value);
}

const MWH_DISPLAY_THRESHOLD_KWH = 10_000;

function shouldDisplayMwh(value: number) {
  return Math.abs(value) >= MWH_DISPLAY_THRESHOLD_KWH;
}

function formatKwh(value: number, lang: Lang = DEFAULT_LANG) {
  if (shouldDisplayMwh(value)) return `${formatNumber(value / 1000, 2, 2)} MWh`;
  return `${formatNumber(value, 2, 2)} ${lang === "uk" ? "кВт·г" : "kWh"}`;
}

function formatChartEnergy(value: number, rounding: "down" | "up", lang: Lang) {
  if (!shouldDisplayMwh(value)) return formatKwh(value, lang);
  const scaled = (value / 1000) * 100;
  const rounded = rounding === "down" ? Math.floor(scaled) : Math.ceil(scaled);
  return `${formatNumber(rounded / 100, 2, 2)} MWh`;
}

function formatKwp(value: number, lang: Lang = DEFAULT_LANG) {
  return `${formatNumber(value, 2, 2)} ${lang === "uk" ? "кВт·п" : "kWp"}`;
}

function formatYieldKwhPerKwp(value: number, lang: Lang = DEFAULT_LANG) {
  return `${formatNumber(value, 2, 0)} ${lang === "uk" ? "кВт·г/кВт·п" : "kWh/kWp"}`;
}

function formatSignedPercent(value: number) {
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatNumber(value)}%`;
}

function formatSignedPercentFromDelta(delta: number, base: number) {
  if (base) return formatSignedPercent((delta / Math.abs(base)) * 100);
  return delta === 0 ? "0%" : "—";
}

function formatUnsignedPercentFromDelta(delta: number, base: number) {
  if (base) return `${formatNumber(Math.abs(delta / base) * 100)}%`;
  return delta === 0 ? "0%" : "—";
}

function energyUnit(lang: Lang) {
  return lang === "uk" ? "кВт·г" : "kWh";
}

function currencyUnit(currency: Currency) {
  return currency === "UAH" ? "₴" : "$";
}

function formatMoney(value: number, currency: Currency, lang: Lang, compact = false) {
  return new Intl.NumberFormat(lang === "uk" ? "uk-UA" : "en-US", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: compact ? 0 : 2,
    maximumFractionDigits: compact ? 0 : 2,
  }).format(value);
}

function formatDisplayMoney(value: number, currency: Currency, lang: Lang, compact = false) {
  return formatMoney(value, currency, lang, compact);
}

function formatTableMoney(value: number, currency: Currency, lang: Lang, compact = false) {
  const parts = new Intl.NumberFormat(lang === "uk" ? "uk-UA" : "en-US", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: compact ? 0 : 2,
    maximumFractionDigits: compact ? 0 : 2,
  }).formatToParts(value);

  return parts
    .filter((part) => part.type !== "currency")
    .map((part) => part.value)
    .join("")
    .trim();
}

function formatUahMoney(value: number, currency: Currency, lang: Lang, usdRate: number, compact = false) {
  return formatDisplayMoney(moneyFromUah(value, currency, usdRate), currency, lang, compact);
}

function formatUsdMoney(value: number, currency: Currency, lang: Lang, usdRate: number, compact = false) {
  return formatDisplayMoney(moneyFromUsd(value, currency, usdRate), currency, lang, compact);
}

function formatAxisValue(value: number, currency?: Currency) {
  const formatted = formatNumber(value, Math.abs(value) >= 100 ? 0 : 2);
  if (!currency) return formatted;
  return `${currency === "UAH" ? "₴" : "$"}${formatted}`;
}

function formatSignedKwh(value: number, lang: Lang) {
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatKwh(value, lang)}`;
}

function formatSignedMoney(value: number, currency: Currency, lang: Lang) {
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatDisplayMoney(value, currency, lang)}`;
}

function formatSignedValue(value: number, format: (value: number) => string) {
  const sign = value > 0 ? "+" : "";
  return `${sign}${format(value)}`;
}

function formatSignedNumber(value: number, maximumFractionDigits = 2, minimumFractionDigits = 2) {
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatNumber(value, maximumFractionDigits, minimumFractionDigits)}`;
}

function formatDeltaPct(delta: number, base: number) {
  if (!base) return "";
  const sign = delta > 0 ? "+" : "";
  return ` (${sign}${formatNumber((delta / Math.abs(base)) * 100)}%)`;
}

function formatDeltaPctComma(delta: number, base: number) {
  return `, ${formatSignedPercentFromDelta(delta, base)}`;
}

function monthRangeLabel(count: number, lang: Lang) {
  return `${count}${lang === "uk" ? "м" : "m"}`;
}

function dayRangeLabel(count: number, lang: Lang) {
  return `${count}${lang === "uk" ? "д" : "d"}`;
}

function lastDayRangeLabel(count: number, lang: Lang) {
  if (lang === "uk") return `Останні ${count} ${ukrainianCountLabel(count, "день", "дні", "днів")}`;
  return `Last ${count} ${count === 1 ? "day" : "days"}`;
}

function lastMonthRangeLabel(count: number, lang: Lang) {
  if (lang === "uk") return `${count === 1 ? "Останній" : "Останні"} ${count} ${ukrainianCountLabel(count, "місяць", "місяці", "місяців")}`;
  return `Last ${count} ${count === 1 ? "month" : "months"}`;
}

function ukrainianCountLabel(count: number, one: string, few: string, many: string) {
  const lastTwo = Math.abs(count) % 100;
  const last = lastTwo % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

function formatMonthRangeValue(month: string, lang: Lang) {
  const [year, monthNumber] = month.split("-").map(Number);
  if (!year || !monthNumber) return month;
  return formatLocalizedDate(new Date(year, monthNumber - 1, 1), lang, {
    month: "short",
    year: "numeric",
  });
}

function formatMonthRangeSelection(fromMonth: string, toMonth: string, lang: Lang) {
  const [from, to] = fromMonth <= toMonth ? [fromMonth, toMonth] : [toMonth, fromMonth];
  return `${formatMonthRangeValue(from, lang)} – ${formatMonthRangeValue(to, lang)}`;
}

function formatDayRangeSelection(fromDate: string, toDate: string, lang: Lang) {
  const [from, to] = fromDate <= toDate ? [fromDate, toDate] : [toDate, fromDate];
  return `${formatDayLabel(new Date(`${from}T00:00:00`), lang)} – ${formatDayLabel(new Date(`${to}T00:00:00`), lang)}`;
}

function chartLevel(value: number, max: number, minVisible = 3) {
  if (value === 0) return 0;
  return Math.max(minVisible, (Math.abs(value) / max) * 100);
}

function deltaTone(value: number) {
  if (value > 0) return "positive";
  if (value < 0) return "negative";
  return "muted";
}

function comparisonDeltaTone(value: number, higherIsBetter: boolean) {
  if (value === 0) return "muted";
  if (higherIsBetter) return value > 0 ? "positive" : "negative";
  return value > 0 ? "negative" : "positive";
}

function comparisonDisplayDelta(value: number, invertSign?: boolean) {
  return invertSign && value !== 0 ? -value : value;
}

interface PvFieldPair {
  readonly first?: PvField;
  readonly second?: PvField;
}

interface PvCoordinate {
  readonly lat: number;
  readonly lng: number;
}

function azimuthDistance(first: number, second: number) {
  const diff = Math.abs(first - second) % 360;
  return Math.min(diff, 360 - diff);
}

function pairPvFieldsByAzimuth(firstFields: readonly PvField[], secondFields: readonly PvField[]): readonly PvFieldPair[] {
  const firstSorted = [...firstFields].sort((a, b) => a.azimuth - b.azimuth);
  const remainingSecond = [...secondFields].sort((a, b) => a.azimuth - b.azimuth);
  const pairs: PvFieldPair[] = [];

  for (const first of firstSorted) {
    let matchIndex = -1;
    let matchDistance = Number.POSITIVE_INFINITY;

    remainingSecond.forEach((second, index) => {
      const distance = azimuthDistance(first.azimuth, second.azimuth);
      if (distance < matchDistance) {
        matchDistance = distance;
        matchIndex = index;
      }
    });

    const second = matchIndex >= 0 ? remainingSecond.splice(matchIndex, 1)[0] : undefined;
    pairs.push({ first, second });
  }

  remainingSecond.forEach((second) => pairs.push({ second }));
  return pairs.sort((a, b) => (a.first?.azimuth ?? a.second?.azimuth ?? 0) - (b.first?.azimuth ?? b.second?.azimuth ?? 0));
}

function pvCoordinate(field: PvField): PvCoordinate | undefined {
  if (typeof field.lat !== "number" || !Number.isFinite(field.lat)) return undefined;
  if (typeof field.lng !== "number" || !Number.isFinite(field.lng)) return undefined;
  return { lat: field.lat, lng: field.lng };
}

function averageCoordinate(fields: readonly PvField[]): PvCoordinate | undefined {
  const coordinates = fields.map(pvCoordinate).filter((coordinate): coordinate is PvCoordinate => coordinate !== undefined);
  if (!coordinates.length) return undefined;
  return {
    lat: coordinates.reduce((sum, field) => sum + field.lat, 0) / coordinates.length,
    lng: coordinates.reduce((sum, field) => sum + field.lng, 0) / coordinates.length,
  };
}

function distanceKm(first?: PvCoordinate, second?: PvCoordinate) {
  if (!first || !second) return undefined;
  const toRad = (value: number) => (value * Math.PI) / 180;
  const earthKm = 6371;
  const dLat = toRad(second.lat - first.lat);
  const dLng = toRad(second.lng - first.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(first.lat)) * Math.cos(toRad(second.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * earthKm * Math.asin(Math.sqrt(a));
}

function formatPvDistance(firstFields: readonly PvField[], secondFields: readonly PvField[]) {
  const km = distanceKm(averageCoordinate(firstFields), averageCoordinate(secondFields));
  if (km === undefined) return undefined;
  if (km < 1) return `${formatNumber(km * 1000, 0, 0)} m`;
  return `${formatNumber(km, 1, 1)} km`;
}

function formatPvFieldValue(field: PvField | undefined, row: "power" | "mounting" | "azimuth" | "slope" | "location" | "elevation", lang: Lang) {
  if (!field) return "—";
  if (row === "power") return formatKwp(field.power / 1000, lang);
  if (row === "mounting") return formatMounting(field.mounting, lang);
  if (row === "azimuth") return `${formatNumber(field.azimuth, 0, 0)}°`;
  if (row === "slope") return `${formatNumber(field.slope, 0, 0)}°`;
  if (row === "location") {
    const coordinate = pvCoordinate(field);
    if (!coordinate) return "—";

    return (
      <a
        className="production-setup-map-link"
        href={`https://www.google.com/maps?q=${coordinate.lat},${coordinate.lng}`}
        target="_blank"
        rel="noreferrer"
      >
        <span>{formatNumber(coordinate.lat, 6, 4)}</span>
        <span>{formatNumber(coordinate.lng, 6, 4)}</span>
      </a>
    );
  }
  return `${formatNumber(field.elevation, 0, 0)} m`;
}

function hasLocationScope(scopes: readonly string[] | undefined) {
  return scopes?.includes("loc") ?? false;
}

interface ColorCodedTableLabelProps {
  readonly label: string;
  readonly color: string;
}

function ColorCodedTableLabel({ label, color }: ColorCodedTableLabelProps) {
  return (
    <span className="chart-inspector-label">
      <i style={{ background: color }} />
      <span className="chart-inspector-label-text">{label}</span>
    </span>
  );
}

interface ProductionComparisonReading {
  readonly plantId: string;
  readonly color: string;
  readonly actual?: number;
  readonly capacity?: number;
  readonly expected?: number;
  readonly pvs: readonly PvField[];
  readonly scopes: readonly string[];
}

function ProductionCapacityInfo({ readings, referenceId, mode, lang }: {
  readonly readings: readonly ProductionComparisonReading[];
  readonly referenceId: string;
  readonly mode: PlantComparisonMode;
  readonly lang: Lang;
}) {
  const t = i18n[lang];
  const [peerId, setPeerId] = useState("");
  const reference = readings.find((reading) => reading.plantId === referenceId);
  const peers = readings.filter((reading) => reading.plantId !== referenceId && (reference?.pvs.length || reading.pvs.length));
  const peer = peers.find((reading) => reading.plantId === peerId) ?? peers[0];
  const firstPvs = reference?.pvs ?? [];
  const secondPvs = peer?.pvs ?? [];
  const actualLabel = lang === "uk" ? "Факт" : "Actual";
  const performanceLabel = lang === "uk" ? "% від PVGIS" : "% of PVGIS";
  const varianceLabel = lang === "uk" ? "Відхилення" : "Variance";
  const setupLabel = lang === "uk" ? "Поточні налаштування масивів" : "Current array setup";
  const capacityNote = lang === "uk"
    ? "Для періоду зі зміною конфігурації потужність зважена за активними календарними днями."
    : "For a period spanning an upgrade, capacity is weighted by active calendar days.";
  const energy = (value: number) => formatNumber(value, 2, 2);
  const setupPairs = peer ? pairPvFieldsByAzimuth(firstPvs, secondPvs) : [];
  const canShowFirstLocation = hasLocationScope(reference?.scopes) && firstPvs.some((field) => pvCoordinate(field) !== undefined);
  const canShowSecondLocation = hasLocationScope(peer?.scopes) && secondPvs.some((field) => pvCoordinate(field) !== undefined);
  const setupDistance = canShowFirstLocation && canShowSecondLocation && setupPairs.length
    ? formatPvDistance(firstPvs, secondPvs)
    : undefined;
  const setupRows: readonly (readonly [string, Parameters<typeof formatPvFieldValue>[1], string])[] = [
    [lang === "uk" ? "Потужність" : "Capacity", "power", colors.blue],
    [lang === "uk" ? "Монтаж" : "Mounting", "mounting", colors.green],
    [lang === "uk" ? "Азимут" : "Azimuth", "azimuth", colors.amber],
    [lang === "uk" ? "Нахил" : "Tilt", "slope", colors.indigo],
    [lang === "uk" ? "Висота" : "Elevation", "elevation", colors.orange],
    ...(canShowFirstLocation || canShowSecondLocation
      ? [[lang === "uk" ? "Локація" : "Location", "location", colors.rose] as const]
      : []),
  ];
  return (
    <div className="info-stack">
      <div className="chart-inspector production-capacity-inspector">
        <table className="chart-inspector-table production-capacity-table">
          <thead>
            <tr>
              <th scope="col">{lang === "uk" ? "Станція" : "Plant"}</th>
              <th scope="col">{actualLabel} · {energyUnit(lang)}<small>{varianceLabel}</small></th>
              <th scope="col">PVGIS · {energyUnit(lang)}<small>{performanceLabel}</small></th>
            </tr>
          </thead>
          <tbody>
            {readings.map(({ plantId, color, actual, capacity, expected }) => {
              const variance = actual !== undefined && expected !== undefined ? actual - expected : undefined;
              const performance = actual !== undefined && expected !== undefined && expected > 0 ? actual / expected * 100 : undefined;
              return (
                <tr key={plantId}>
                  <th scope="row">
                    <ColorCodedTableLabel label={plantId} color={color} />
                    <small>{[capacity === undefined ? undefined : formatKwp(capacity, lang),
                      plantId === referenceId ? t.comparisonReference : undefined].filter(Boolean).join(" · ")}</small>
                  </th>
                  <td>
                    {actual === undefined ? t.comparisonNoData : energy(actual)}
                    {variance !== undefined ? <small>{formatSignedValue(variance, energy)}</small> : null}
                  </td>
                  <td>
                    {expected === undefined ? "—" : energy(expected)}
                    {performance !== undefined ? <small>{formatNumber(performance, 2)}%</small> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {mode === "monthly" ? <p className="production-capacity-note production-capacity-note-below">{capacityNote}</p> : null}
      {reference && peer && setupPairs.length > 0 && (
        <section className="production-setup">
          <strong>{setupLabel}</strong>
          {peers.length > 1 ? (
            <label className="production-setup-peer">
              <span>{reference.plantId} · {t.comparisonReference}</span>
              <select aria-label={lang === "uk" ? "Станція для порівняння масивів" : "Plant for array comparison"}
                value={peer.plantId} onChange={(event) => setPeerId(event.target.value)}>
                {peers.map(({ plantId }) => <option key={plantId} value={plantId}>{plantId}</option>)}
              </select>
            </label>
          ) : null}
          <div className="production-setup-scroller">
            {setupPairs.map((pair, index) => (
              <section className="chart-inspector production-setup-card" key={`${pair.first?.id ?? "none"}-${pair.second?.id ?? "none"}-${index}`}>
                <table className="chart-inspector-table production-setup-table">
                  <thead>
                    <tr>
                      <th>{lang === "uk" ? `Масив ${index + 1}` : `Array ${index + 1}`}</th>
                      <th>{reference.plantId}</th>
                      <th>{peer.plantId}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {setupRows.map(([label, row, color]) => (
                      <tr key={row}>
                        <th><ColorCodedTableLabel label={label} color={color} /></th>
                        <td>{row === "location" && !canShowFirstLocation ? "—" : formatPvFieldValue(pair.first, row, lang)}</td>
                        <td>{row === "location" && !canShowSecondLocation ? "—" : formatPvFieldValue(pair.second, row, lang)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ))}
          </div>
          {setupDistance && (
            <div className="production-capacity-card-row production-setup-distance">
              <span>{lang === "uk" ? "Відстань між станціями" : "Plant distance"}</span>
              <b>{setupDistance}</b>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function lossesTotal(row: MonthRow) {
  return (row.lossesDay ?? 0) + (row.lossesNight ?? 0);
}

function tariffFromRow(row: MonthRow): Tariff {
  return {
    importDay: row.importPriceDay,
    importNight: row.importPriceNight,
    electricHeatingThresholdKwh: row.electricHeatingThresholdKwh,
    export: row.exportPrice,
    exportNight: row.exportPriceNight,
    exportTaxes: [
      ["vat", row.exportPersonalIncomeTax],
      ["mil", row.exportMilitary],
    ],
  };
}

function taxFraction(value: number) {
  return value > 1 ? value / 100 : value;
}

function netExportRate(row: MonthRow) {
  return row.exportPrice * (1 - taxFraction(row.exportPersonalIncomeTax) - taxFraction(row.exportMilitary));
}

function netExportNightRate(row: MonthRow) {
  return row.exportPriceNight * (1 - taxFraction(row.exportPersonalIncomeTax) - taxFraction(row.exportMilitary));
}

function exportPayoutKwh(row: MonthRow) {
  return Math.max(0, -row.balance);
}

function exportPayoutUah(row: MonthRow) {
  return splitExportPayout(row, tariffFromRow(row));
}

function exportPayoutSplit(row: MonthRow) {
  const surplus = exportPayoutKwh(row);
  const total = exportTotal(row);
  if (!surplus || !total) return { day: 0, night: 0 };

  const day = surplus * (row.exportDay / total);
  return { day, night: surplus - day };
}

function hasSplitExportPrice(row: MonthRow) {
  return Math.abs(netExportPrice(row) - netExportNightPrice(row)) > 0.000001;
}

function productionSoldUah(row: MonthRow) {
  return row.production * netExportRate(row);
}

function sameMonth(first: Date, second: Date) {
  return first.getFullYear() === second.getFullYear() && first.getMonth() === second.getMonth();
}

function monthStart(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function chartBand(innerWidth: number, count: number, maxBand = 72) {
  return Math.min(innerWidth / Math.max(count, 1), maxBand);
}

const FIXED_CHART_BAND = 52;
const PAIRED_CHART_BAR_WIDTH = 14;
const STACKED_CHART_BAR_WIDTH = 25;

function chartScrollClassName(_itemCount: number, _alwaysScrollable = false) {
  return "chart-scroll";
}

function chartWidthForItemCount(itemCount: number, isMobile: boolean, fixedBandPadding?: number) {
  if (fixedBandPadding !== undefined) {
    return fixedBandPadding + FIXED_CHART_BAND * Math.max(itemCount, 1);
  }
  if (!isMobile || itemCount > 4) return 900;
  return Math.max(360, 40 + 22 + chartBand(900 - 40 - 22, itemCount) * Math.max(itemCount, 1));
}

interface ChartDimensions {
  readonly width: number;
  readonly band: number;
  readonly plotStart: number;
}

function chartDimensionsForItemCount(
  itemCount: number,
  isMobile: boolean,
  fixedBarDensity: boolean,
  leadingInset: number,
  trailingInset: number,
  viewportWidth: number,
): ChartDimensions {
  const horizontalPadding = leadingInset + trailingInset;
  const contentWidth = chartWidthForItemCount(itemCount, isMobile, fixedBarDensity ? horizontalPadding : undefined);
  const width = fixedBarDensity ? Math.max(contentWidth, viewportWidth) : contentWidth;
  const innerWidth = width - horizontalPadding;
  const band = fixedBarDensity ? FIXED_CHART_BAND : chartBand(innerWidth, itemCount);
  return { width, band, plotStart: leadingInset };
}

function useDesktopChartEndScroll(
  isMobile: boolean,
  enabled: boolean,
  itemCount: number,
  firstPeriod?: string,
  lastPeriod?: string,
) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);

  React.useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    const updateWidth = () => setViewportWidth(element.clientWidth);
    updateWidth();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateWidth);
      return () => window.removeEventListener("resize", updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  React.useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !enabled) return;
    element.scrollLeft = isMobile ? 0 : element.scrollWidth;
  }, [enabled, firstPeriod, isMobile, itemCount, lastPeriod, viewportWidth]);

  return [scrollRef, viewportWidth] as const;
}

function projectedProduction(row: MonthRow, projection?: ProductionProjection | null, launchDate?: Date) {
  const value = expectedProductionForRow(row, projection, launchDate);
  return value !== undefined && Number.isFinite(value) ? value : undefined;
}

function formatMounting(value: string, lang: Lang) {
  if (lang !== "uk") return value;
  const mounting: Record<string, string> = {
    building: "на будівлі",
    free: "на землі",
  };
  return mounting[value] ?? value;
}

function pct(value: number) {
  if (!Number.isFinite(value)) return "0%";
  return `${formatNumber(value)}%`;
}

function formatConsumptionWithSolar(consumed: number, imported: number, lang: Lang) {
  return `${formatChartEnergy(consumed, "up", lang)} · ${pct(solarCoveragePercent(consumed, imported))} ${i18n[lang].solarCoverage}`;
}

function monthShort(month: string) {
  if (month.includes("-")) {
    const [, , d] = month.split("-");
    return d;
  }
  const [m, y] = month.split(".");
  return `${m}.${y.slice(2)}`;
}

function normalizeUkrainianDateLabel(value: string) {
  return value
    .replace(/\s+р\.(?=,|$)/gu, "")
    .replace(/([\p{L}]{3,})\.(?=,|\s|$)/gu, "$1");
}

function formatLocalizedDate(date: Date, lang: Lang, options: Intl.DateTimeFormatOptions) {
  const value = new Intl.DateTimeFormat(lang === "uk" ? "uk-UA" : "en-US", options).format(date);
  return lang === "uk" ? normalizeUkrainianDateLabel(value) : value;
}

function formatDayLabel(date: Date, lang: Lang) {
  return formatLocalizedDate(date, lang, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatDataRowCount(count: number, period: "monthly" | "daily", lang: Lang) {
  if (lang === "en") {
    const unit = period === "monthly" ? "month" : "day";
    return `${count} ${unit}${count === 1 ? "" : "s"} of data`;
  }

  const plural = new Intl.PluralRules("uk-UA").select(count);
  const unit = period === "monthly"
    ? plural === "one" ? "місяць" : plural === "few" ? "місяці" : plural === "many" ? "місяців" : "місяця"
    : plural === "one" ? "день" : plural === "few" ? "дні" : plural === "many" ? "днів" : "дня";
  return `${count} ${unit} даних`;
}

function formatDayOnlyLabel(date: Date, lang: Lang) {
  return formatLocalizedDate(date, lang, {
    day: "numeric",
  });
}

function formatDateTimeLabel(date: Date, lang: Lang) {
  return formatLocalizedDate(date, lang, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatMonthYear(date: Date, lang: Lang) {
  return formatLocalizedDate(date, lang, {
    month: "long",
    year: "numeric",
  });
}

function formatMonthOnly(date: Date, lang: Lang) {
  return formatLocalizedDate(date, lang, {
    month: "long",
  });
}

function formatMonthShortOnly(date: Date, lang: Lang) {
  return formatLocalizedDate(date, lang, {
    month: "short",
  });
}

function formatPeriodLabel(row: MonthRow, lang: Lang = DEFAULT_LANG) {
  return row.month.includes("-") ? formatDayLabel(row.date, lang) : row.month;
}

function formatLaunchDate(date: Date, lang: Lang) {
  return formatLocalizedDate(date, lang, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function formatDuration(months: number, lang: Lang) {
  if (months <= 0) return lang === "uk" ? "0 місяців" : "0 months";
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (!years) return lang === "uk" ? `${months} міс.` : `${months} months`;
  const yearText = lang === "uk" ? `${years} р.` : `${years} ${years === 1 ? "year" : "years"}`;
  const monthText = rest ? (lang === "uk" ? `${rest} міс.` : `${rest} ${rest === 1 ? "month" : "months"}`) : "";
  return [yearText, monthText].filter(Boolean).join(" ");
}

function fullDurationBetween(start: Date, end: Date) {
  let months = (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth();
  if (end.getDate() < start.getDate()) months -= 1;
  months = Math.max(0, months);

  const monthAnchor = new Date(start);
  monthAnchor.setMonth(start.getMonth() + months);
  const millisecondsPerDay = 24 * 60 * 60 * 1000;
  const days = Math.max(0, Math.floor((startOfDay(end).getTime() - startOfDay(monthAnchor).getTime()) / millisecondsPerDay));
  return { months, days };
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function daysBetween(start: Date, end: Date) {
  const millisecondsPerDay = 24 * 60 * 60 * 1000;
  return Math.floor((startOfDay(end).getTime() - startOfDay(start).getTime()) / millisecondsPerDay);
}

function addDays(date: Date, days: number) {
  const next = startOfDay(date);
  next.setDate(next.getDate() + days);
  return next;
}

function daysInMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
}

function dayOfYear(date: Date) {
  const start = new Date(date.getFullYear(), 0, 0);
  return Math.floor((startOfDay(date).getTime() - start.getTime()) / (24 * 60 * 60 * 1000));
}

function daylightMinutes(date: Date, coordinate: PvCoordinate) {
  const latitudeRad = (coordinate.lat * Math.PI) / 180;
  const declination = 0.409 * Math.sin(((2 * Math.PI) / 365) * dayOfYear(date) - 1.39);
  const hourAngleValue = -Math.tan(latitudeRad) * Math.tan(declination);
  const hourAngle = Math.acos(Math.min(1, Math.max(-1, hourAngleValue)));
  return (24 * 60 * hourAngle) / Math.PI;
}

function daylightWindow(date: Date, coordinate: PvCoordinate) {
  const noon = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
  const timezoneOffsetHours = -noon.getTimezoneOffset() / 60;
  const solarNoonHour = 12 + timezoneOffsetHours - coordinate.lng / 15;
  const daylightHours = daylightMinutes(date, coordinate) / 60;
  return {
    start: new Date(date.getFullYear(), date.getMonth(), date.getDate(), solarNoonHour - daylightHours / 2),
    end: new Date(date.getFullYear(), date.getMonth(), date.getDate(), solarNoonHour + daylightHours / 2),
  };
}

function elapsedDaylightMinutes(date: Date, asOf: Date, coordinate: PvCoordinate) {
  if (asOf < startOfDay(date)) return 0;
  const { start, end } = daylightWindow(date, coordinate);
  if (asOf >= end) return daylightMinutes(date, coordinate);
  if (asOf <= start) return 0;
  return Math.max(0, (asOf.getTime() - start.getTime()) / (60 * 1000));
}

function monthDaylightMinutes(date: Date, coordinate: PvCoordinate) {
  return Array.from({ length: daysInMonth(date) }, (_, index) =>
    daylightMinutes(new Date(date.getFullYear(), date.getMonth(), index + 1), coordinate),
  ).reduce((sum, minutes) => sum + minutes, 0);
}

function elapsedMonthDaylightMinutes(date: Date, asOf: Date, coordinate: PvCoordinate) {
  if (!sameMonth(date, asOf)) return monthDaylightMinutes(date, coordinate);
  return Array.from({ length: asOf.getDate() }, (_, index) => {
    const currentDate = new Date(date.getFullYear(), date.getMonth(), index + 1);
    return index + 1 === asOf.getDate()
      ? elapsedDaylightMinutes(currentDate, asOf, coordinate)
      : daylightMinutes(currentDate, coordinate);
  }).reduce((sum, minutes) => sum + minutes, 0);
}

function forecastMonthValue(value: number, date: Date, asOf = new Date(), coordinate?: PvCoordinate) {
  if (!coordinate) return monthlyPaceEstimate(value, date, asOf) ?? value;
  const totalDaylight = monthDaylightMinutes(date, coordinate);
  const elapsedDaylight = Math.max(60, elapsedMonthDaylightMinutes(date, asOf, coordinate));
  return (value / elapsedDaylight) * totalDaylight;
}

function forecastProductionValue(
  value: number,
  date: Date,
  asOf: Date,
  projection: ProductionProjection | null | undefined,
  rows: readonly MonthRow[],
  launchDate?: Date,
  coordinate?: PvCoordinate,
) {
  const daylightProjection = forecastMonthValue(value, date, asOf, coordinate);
  const expected = expectedProductionForMonth(date, projection, launchDate);
  if (!expected || expected <= 0) return daylightProjection;

  const performanceFactor = normalizedProductionPerformance(rows, projection, launchDate, asOf);
  if (performanceFactor === undefined) return daylightProjection;

  const pvgisProjection = expected * performanceFactor;
  const elapsedShare = coordinate
    ? Math.min(1, Math.max(0, elapsedMonthDaylightMinutes(date, asOf, coordinate) / monthDaylightMinutes(date, coordinate)))
    : !sameMonth(date, asOf)
      ? 1
      : Math.min(1, Math.max(0, (asOf.getDate() - 1 + asOf.getHours() / 24) / daysInMonth(date)));
  const currentPaceWeight = Math.min(0.85, Math.max(0.2, elapsedShare));
  return daylightProjection * currentPaceWeight + pvgisProjection * (1 - currentPaceWeight);
}

function formatActiveDuration(duration: { months: number; days: number }, lang: Lang) {
  if (duration.months === 0) {
    return lang === "uk" ? `${duration.days} дн.` : `${duration.days} ${duration.days === 1 ? "day" : "days"}`;
  }
  const parts = [formatDuration(duration.months, lang)];
  if (duration.days > 0) {
    parts.push(lang === "uk" ? `${duration.days} дн.` : `${duration.days} ${duration.days === 1 ? "day" : "days"}`);
  }
  return parts.join(" ");
}

function formatCompactActiveDuration(duration: { months: number; days: number }, lang: Lang) {
  const years = Math.floor(duration.months / 12);
  const months = duration.months % 12;
  const yearUnit = lang === "uk" ? "р" : "y";
  const monthUnit = lang === "uk" ? "м" : "m";
  const dayUnit = lang === "uk" ? "д" : "d";
  const parts = [
    years ? `${years}${yearUnit}` : "",
    months ? `${months}${monthUnit}` : "",
    duration.days || (!years && !months) ? `${duration.days}${dayUnit}` : "",
  ];
  return parts.filter(Boolean).join(" ");
}

function formatCompactDateDistance(date: Date, lang: Lang, referenceDate = new Date()) {
  const [start, end] = date <= referenceDate ? [date, referenceDate] : [referenceDate, date];
  return formatCompactActiveDuration(fullDurationBetween(start, end), lang);
}

function netExportPrice(row: MonthRow) {
  return netExportRate(row);
}

function netExportNightPrice(row: MonthRow) {
  return netExportNightRate(row);
}

function filteredMonthlyRows(
  sourceRows: readonly MonthRow[],
  range: RangeKey,
  fromMonth: string,
  toMonth: string,
) {
  if (range === "all" || !fromMonth || !toMonth) return sourceRows;
  const [from, to] = fromMonth <= toMonth ? [fromMonth, toMonth] : [toMonth, fromMonth];
  return sourceRows.filter((row) => monthKey(row.date) >= from && monthKey(row.date) <= to);
}

function firstDateKey(rows: readonly MonthRow[]) {
  return rows.length ? dateKey(rows[rows.length - 1].date) : "";
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => (typeof window === "undefined" ? false : window.matchMedia(query).matches));

  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matches;
}

function App({
  initialLang = DEFAULT_LANG,
  initialData,
  onLangChange,
  onSignOut,
  portalPlants = [],
  selectedPortalPlantId,
  onPortalPlantSelect,
}: {
  readonly initialLang?: Lang;
  readonly initialData?: LoadedData;
  readonly onLangChange?: (lang: Lang) => void;
  readonly onSignOut?: () => void;
  readonly portalPlants?: readonly PortalPlant[];
  readonly selectedPortalPlantId?: string;
  readonly onPortalPlantSelect?: (plantId: string) => Promise<void>;
}) {
  const dataState = useDashboardData(initialData);
  const payments = usePayments(dataState.plantId, !dataState.isLoading && Boolean(dataState.commercialDate), dataState.updatedAt, dataState.payments);
  // Based on the stored rows, so What-if edits never change which months can be paid.
  const payableMonths = useMemo(() => new Set(
    dataState.rows
      .filter((row) => isPayableMonth(row, dataState.commercialDate, payments.today))
      .map((row) => monthKey(row.date)),
  ), [dataState.commercialDate, dataState.rows, payments.today]);
  const recordedPayments = useMemo(() => new Map(
    payments.access.status === "ready" ? payments.access.data.months.map((record) => [record.month, record.payments]) : [],
  ), [payments.access]);
  const finesByMonth = useMemo(() => {
    if (payments.access.status !== "ready") return undefined;
    const { data } = payments.access;
    return new Map(dataState.rows.flatMap((row) => {
      const month = monthKey(row.date);
      const dueKop = actAmountKop(row);
      return dueKop !== undefined && payableMonths.has(month)
        ? [[month, calculateFines({ month, payments: recordedPayments.get(month) ?? [] }, dueKop, data, payments.today)] as const]
        : [];
    }));
  }, [dataState.rows, payableMonths, payments.access, payments.today, recordedPayments]);
  // Based on the stored rows, so What-if edits never add or remove a mark.
  const paidMonths = useMemo(() => new Set(
    dataState.rows
      .filter((row) => row.electricityPayment > 0 && finesByMonth?.get(monthKey(row.date))?.isPaid)
      .map((row) => monthKey(row.date)),
  ), [dataState.rows, finesByMonth]);
  const [viewMode, setViewMode] = useState<ViewMode>("monthly");
  const [overviewViewMode, setOverviewViewMode] = useState<OverviewMode>("monthly");
  const [mountedViewModes, setMountedViewModes] = useState<ReadonlySet<ViewMode>>(() => new Set(["monthly"]));
  const [isMobileSettingsOpen, setMobileSettingsOpen] = useState(false);
  const [marketRefresh, setMarketRefresh] = useState(0);
  const [isMarketLoading, setMarketLoading] = useState(false);
  const mobileSettingsButtonRef = useRef<HTMLButtonElement | null>(null);
  const [isPortalPlantSelectorOpen, setPortalPlantSelectorOpen] = useState(false);
  const portalPlantSelectorButtonRef = useRef<HTMLButtonElement | null>(null);
  const [range, setRange] = useState<RangeKey>("all");
  const [rangeFromMonth, setRangeFromMonth] = useState("");
  const [rangeToMonth, setRangeToMonth] = useState("");
  const [dailyRange, setDailyRange] = useState<DailyRangeKey>("range");
  const [dailyFromDate, setDailyFromDate] = useState("");
  const [dailyToDate, setDailyToDate] = useState("");
  const [currency, setCurrency] = useState<Currency>("UAH");
  const [firstMonth, setFirstMonth] = useState("");
  const [secondMonth, setSecondMonth] = useState("");
  const [isMonthlyCompareOpen, setMonthlyCompareOpen] = useState(false);
  const [firstDay, setFirstDay] = useState("");
  const [secondDay, setSecondDay] = useState("");
  const [isDailyCompareOpen, setDailyCompareOpen] = useState(false);
  const [recordsPeriod, setRecordsPeriod] = useState<"monthly" | "daily" | null>(null);
  const [comparisonDraft, setComparisonDraft] = useState<PlantComparisonSelection>();
  const [plantComparisonMode, setPlantComparisonMode] = useState<PlantComparisonMode>("daily");
  const [comparisonMonthChoice, setPlantComparisonMonth] = useState("");
  const [comparisonYearChoice, setPlantComparisonYear] = useState("");
  const [comparisonResult, setComparisonResult] = useState<PlantComparisonResult | null>(null);
  const [comparisonPlantCache, setComparisonPlantCache] = useState<ReadonlyMap<string, PlantComparison>>(() => new Map());
  const [isPlantComparisonLoading, setPlantComparisonLoading] = useState(false);
  const [infoModal, setInfoModal] = useState<InfoModal | null>(null);
  const [monthlyProductionCapacity, setMonthlyProductionCapacity] = useState<string>();
  const [financeSummaryRow, setFinanceSummaryRow] = useState<MonthRow | null>(null);
  const [documentsModalRow, setDocumentsModalRow] = useState<MonthRow | null>(null);
  const [tariffScenarios, setTariffScenarios] = useState<Readonly<Record<string, MonthTariffScenario>>>({});
  const [whatIfEditorMonth, setWhatIfEditorMonth] = useState("");
  const [lang, setLang] = useState<Lang>(initialLang);
  const [viewPresentation, setViewPresentation] = useState<ViewPresentationState>(() => ({
    monthly: { lang: initialLang, currency: "UAH" },
    daily: { lang: initialLang, currency: "UAH" },
    comparison: { lang: initialLang, currency: "UAH" },
    market: { lang: initialLang, currency: "UAH" },
  }));
  const presentationWarmupCancelRef = useRef<() => void>(() => undefined);
  const scheduleInactiveViewPresentations = React.useCallback((
    nextLang: Lang,
    nextCurrency: Currency,
    activeViewMode: ViewMode,
  ) => {
    presentationWarmupCancelRef.current();

    const pending = (["monthly", "daily", "comparison"] as const).filter((mode) => mode !== activeViewMode);
    let cancelled = false;
    let idleHandle: number | undefined;
    let timeoutHandle: number | undefined;

    const warmNext = () => {
      if (cancelled) return;
      const nextViewMode = pending.shift();
      if (!nextViewMode) return;
      React.startTransition(() => {
        setViewPresentation((current) => {
          const currentPresentation = current[nextViewMode];
          if (currentPresentation.lang === nextLang && currentPresentation.currency === nextCurrency) return current;
          return {
            ...current,
            [nextViewMode]: { lang: nextLang, currency: nextCurrency },
          };
        });
      });
      schedule();
    };
    const schedule = () => {
      if (cancelled || pending.length === 0) return;
      if ("requestIdleCallback" in window) {
        idleHandle = window.requestIdleCallback(warmNext, { timeout: 1500 });
      } else {
        timeoutHandle = setTimeout(warmNext, 250);
      }
    };

    timeoutHandle = setTimeout(schedule, 500);
    presentationWarmupCancelRef.current = () => {
      cancelled = true;
      if (idleHandle !== undefined) window.cancelIdleCallback(idleHandle);
      if (timeoutHandle !== undefined) window.clearTimeout(timeoutHandle);
    };
  }, []);
  const updateActiveViewPresentation = React.useCallback((nextLang: Lang, nextCurrency: Currency) => {
    React.startTransition(() => {
      setViewPresentation((current) => {
        const currentPresentation = current[viewMode];
        if (currentPresentation.lang === nextLang && currentPresentation.currency === nextCurrency) return current;
        return {
          ...current,
          [viewMode]: { lang: nextLang, currency: nextCurrency },
        };
      });
    });
    scheduleInactiveViewPresentations(nextLang, nextCurrency, viewMode);
  }, [scheduleInactiveViewPresentations, viewMode]);
  const setAppLang = React.useCallback((nextLang: Lang) => {
    if (nextLang === lang) return;
    setLang(nextLang);
    onLangChange?.(nextLang);
    updateActiveViewPresentation(nextLang, currency);
  }, [currency, lang, onLangChange, updateActiveViewPresentation]);
  const setAppCurrency = React.useCallback((nextCurrency: Currency) => {
    if (nextCurrency === currency) return;
    setCurrency(nextCurrency);
    updateActiveViewPresentation(lang, nextCurrency);
  }, [currency, lang, updateActiveViewPresentation]);
  const t = i18n[lang];
  const selectViewMode = (nextViewMode: ViewMode) => {
    React.startTransition(() => {
      setViewPresentation((current) => {
        const nextPresentation = current[nextViewMode];
        if (nextPresentation.lang === lang && nextPresentation.currency === currency) return current;
        return {
          ...current,
          [nextViewMode]: { lang, currency },
        };
      });
      setMountedViewModes((current) => current.has(nextViewMode) ? current : new Set([...current, nextViewMode]));
      setViewMode(nextViewMode);
      if (nextViewMode === "monthly" || nextViewMode === "daily") setOverviewViewMode(nextViewMode);
    });
  };
  const selectViewModeOrScrollTop = (nextViewMode: ViewMode) => {
    if (viewMode === nextViewMode) {
      window.scrollTo(0, 0);
      return;
    }
    selectViewMode(nextViewMode);
  };
  // Mounted views retain layout state while hidden. Reset the document position when another view
  // becomes visible so its content never inherits the previous view's scroll offset.
  const previousViewModeRef = useRef(viewMode);
  React.useLayoutEffect(() => {
    if (previousViewModeRef.current === viewMode) return;
    previousViewModeRef.current = viewMode;
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [viewMode]);
  const closeMobileSettings = React.useCallback(() => {
    setMobileSettingsOpen(false);
    window.requestAnimationFrame(() => mobileSettingsButtonRef.current?.focus());
  }, []);
  const canSelectPortalPlant = portalPlants.length > 1 && Boolean(onPortalPlantSelect);
  const openPortalPlantSelector = (event: React.MouseEvent<HTMLButtonElement>) => {
    portalPlantSelectorButtonRef.current = event.currentTarget;
    setPortalPlantSelectorOpen(true);
  };
  const closePortalPlantSelector = React.useCallback(() => {
    setPortalPlantSelectorOpen(false);
    window.requestAnimationFrame(() => portalPlantSelectorButtonRef.current?.focus());
  }, []);
  const gridDays = dataState.gridDays ?? EMPTY_GRID_DAYS;
  const gridFirst = gridDays[0]?.date ?? "";
  const gridLast = gridDays.at(-1)?.date ?? "";
  const dailyDateBounds = useMemo(() => {
    const first = dataState.dailyRows[0];
    const last = dataState.dailyRows.at(-1);
    return combinedBounds([first ? dateKey(first.date) : "", last ? dateKey(last.date) : ""], [gridFirst, gridLast]);
  }, [dataState.dailyRows, gridFirst, gridLast]);
  const monthBounds = useMemo(() => {
    const first = dataState.rows[0];
    const last = dataState.rows.at(-1);
    return combinedBounds([first ? monthKey(first.date) : "", last ? monthKey(last.date) : ""], [gridFirst.slice(0, 7), gridLast.slice(0, 7)]);
  }, [dataState.rows, gridFirst, gridLast]);
  const monthOptions = useMemo(() => calendarPeriods(monthBounds, "monthly")
    .map((key) => [key, formatMonthYear(new Date(`${key}-01T00:00:00`), lang)] as const), [monthBounds, lang]);
  const selectedDailyBounds = useMemo(() => resolveDailyRange(dailyRange, dailyFromDate, dailyToDate, dailyDateBounds),
    [dailyRange, dailyFromDate, dailyToDate, dailyDateBounds]);
  const selectedMonthBounds = useMemo(() => range === "range" && rangeFromMonth && rangeToMonth
    ? orderedBounds(rangeFromMonth, rangeToMonth) : monthBounds, [range, rangeFromMonth, rangeToMonth, monthBounds]);
  const dailyRows = useMemo(() => {
    const [from, to] = selectedDailyBounds;
    return dailyRange === "all" ? dataState.dailyRows : dataState.dailyRows.filter((row) => {
      const key = dateKey(row.date);
      return key >= from && key <= to;
    });
  }, [dailyRange, selectedDailyBounds, dataState.dailyRows]);
  const openChartInfo = React.useCallback((title: string, body: React.ReactNode) => setInfoModal({ kind: "chartInfo", title, body }), []);

  useEffect(() => {
    const latest = dataState.rows.at(-1);
    const previous = dataState.rows.at(-2);
    const availableMonths = new Set(dataState.rows.map((row) => monthKey(row.date)));
    if ((!firstMonth || !availableMonths.has(firstMonth)) && (previous || latest)) {
      setFirstMonth(monthKey((previous ?? latest)!.date));
    }
    if ((!secondMonth || !availableMonths.has(secondMonth)) && latest) setSecondMonth(monthKey(latest.date));
  }, [dataState.rows, firstMonth, secondMonth]);

  useEffect(() => {
    const latest = dataState.dailyRows.at(-1);
    const previous = dataState.dailyRows.at(-2);
    if (!firstDay && previous) setFirstDay(dateKey(previous.date));
    if (!secondDay && latest) setSecondDay(dateKey(latest.date));
  }, [dataState.dailyRows, firstDay, secondDay]);

  useEffect(() => {
    if (!monthOptions.length) return;
    const firstMonth = monthOptions[0][0];
    const latestMonth = monthOptions.at(-1)?.[0] ?? firstMonth;
    if (!rangeFromMonth || !monthOptions.some(([value]) => value === rangeFromMonth)) setRangeFromMonth(firstMonth);
    if (!rangeToMonth || !monthOptions.some(([value]) => value === rangeToMonth)) setRangeToMonth(latestMonth);
  }, [monthOptions, rangeFromMonth, rangeToMonth]);

  useEffect(() => {
    const [firstKey, latestKey] = dailyDateBounds;
    if (!latestKey) return;
    const [defaultFrom] = latestDailyMonthRange(dailyDateBounds);
    if (!dailyFromDate || dailyFromDate < firstKey || dailyFromDate > latestKey) setDailyFromDate(defaultFrom);
    if (!dailyToDate || dailyToDate < firstKey || dailyToDate > latestKey) setDailyToDate(latestKey);
  }, [dailyFromDate, dailyToDate, dailyDateBounds]);

  useEffect(() => {
    if (viewMode !== "monthly") setMonthlyCompareOpen(false);
    if (viewMode !== "daily") setDailyCompareOpen(false);
    setRecordsPeriod(null);
  }, [viewMode]);

  const readablePlantOptions = useMemo(
    () => [dataState.plantId, ...dataState.readablePlantIds].filter((plantId, index, plantIds) => plantId && plantIds.indexOf(plantId) === index),
    [dataState.plantId, dataState.readablePlantIds],
  );
  const comparisonSelection = useMemo(
    () => normalizeComparisonSelection(readablePlantOptions, dataState.plantId, comparisonDraft),
    [comparisonDraft, dataState.plantId, readablePlantOptions],
  );
  const viewOptions = ["monthly", "daily", "comparison"] as const;

  useEffect(() => {
    if (!whatIfEditorMonth) return undefined;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setWhatIfEditorMonth("");
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [whatIfEditorMonth]);

  useEffect(() => {
    document.documentElement.lang = lang;
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  }, [lang]);

  useEffect(() => () => presentationWarmupCancelRef.current(), []);

  const dailyRowsByMonth = useMemo(() => {
    const grouped = new Map<string, MonthRow[]>();
    dataState.dailyRows.forEach((row) => {
      const key = monthKey(row.date);
      grouped.set(key, [...grouped.get(key) ?? [], row]);
    });
    return grouped;
  }, [dataState.dailyRows]);
  const repricedRows = useMemo(
    () => dataState.rows.map((row) => {
      const key = monthKey(row.date);
      const scenario = tariffScenarios[key];
      return scenario ? repriceMonthRow(row, scenario, dailyRowsByMonth.get(key)) : row;
    }),
    [dailyRowsByMonth, dataState.rows, tariffScenarios],
  );
  const monthlySourceRows = repricedRows;
  const spendingUsdRateById = useMemo(
    () => new Map(dataState.spendings.map((spending) => [
      spending.id,
      investmentUsdRateForDate(spending.date, monthlySourceRows),
    ] as const)),
    [dataState.spendings, monthlySourceRows],
  );
  const rows = useMemo(() => {
    return filteredMonthlyRows(monthlySourceRows, range, rangeFromMonth, rangeToMonth);
  }, [monthlySourceRows, range, rangeFromMonth, rangeToMonth]);
  const tariffOverrideMonths = useMemo(() => new Set(Object.keys(tariffScenarios)), [tariffScenarios]);
  const tariffScenarioCells = useMemo(() => {
    const sourceRows = new Map(dataState.rows.map((row) => [monthKey(row.date), row]));
    return new Map(Object.entries(tariffScenarios).map(([key, scenario]) => {
      const sourceRow = sourceRows.get(key);
      const cells = new Set<TariffScenarioCell>();
      if (!sourceRow) return [key, cells] as const;

      if (!nearlyEqual(scenario.netExportDayUahPerKwh, netExportPrice(sourceRow))) cells.add("export");
      if (
        !nearlyEqual(scenario.importDayUahPerKwh, sourceRow.importPriceDay)
        || !nearlyEqual(scenario.importNightUahPerKwh, sourceRow.importPriceNight)
      ) cells.add("import");
      if (!nearlyEqual(scenario.usdRate, sourceRow.usdRate)) cells.add("usdRate");
      return [key, cells] as const;
    }));
  }, [dataState.rows, tariffScenarios]);
  const tariffOverrides = useMemo(() => {
    if (tariffOverrideMonths.size === 0) return undefined;
    return new Map(
      repricedRows
        .filter((row) => tariffOverrideMonths.has(monthKey(row.date)))
        .map((row) => [monthKey(row.date), { tariff: tariffFromRow(row), usdRate: row.usdRate }] as const),
    );
  }, [repricedRows, tariffOverrideMonths]);
  const productionProjection = dataState.projection ?? null;
  const projectedProductionTotal = useMemo(() => {
    const values = rows
      .map((row) => projectedProduction(row, productionProjection, dataState.launchDate))
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return values.length ? values.reduce((sum, value) => sum + value, 0) : undefined;
  }, [dataState.launchDate, productionProjection, rows]);

  const openDocumentsModal = (row: MonthRow) => {
    setDocumentsModalRow(dataState.rows.find((sourceRow) => monthKey(sourceRow.date) === monthKey(row.date)) ?? row);
  };

  const applyTariffScenario = (key: string, scenario: MonthTariffScenario) => {
    const sourceRow = dataState.rows.find((row) => monthKey(row.date) === key);
    if (!sourceRow) return;
    const isOriginal = nearlyEqual(scenario.netExportDayUahPerKwh, netExportPrice(sourceRow))
      && nearlyEqual(scenario.importDayUahPerKwh, sourceRow.importPriceDay)
      && nearlyEqual(scenario.importNightUahPerKwh, sourceRow.importPriceNight)
      && nearlyEqual(scenario.usdRate, sourceRow.usdRate);

    setTariffScenarios((current) => {
      if (!isOriginal) return { ...current, [key]: scenario };
      const { [key]: _removed, ...remaining } = current;
      return remaining;
    });
    setWhatIfEditorMonth("");
  };

  const resetTariffScenario = (key: string) => {
    setTariffScenarios((current) => {
      const { [key]: _removed, ...remaining } = current;
      return remaining;
    });
    setWhatIfEditorMonth("");
  };

  const { plantComparisonMonthOptions, plantComparisonYearOptions } = useMemo(() => {
    const { months, years } = comparisonPeriods([
      { rows: dataState.rows, dailyRows: dataState.dailyRows, gridDays: dataState.gridDays },
      ...comparisonSelection.plantIds
        .map((plantId) => comparisonPlantCache.get(plantId))
        .filter((plant): plant is PlantComparison => Boolean(plant)),
    ]);
    if (comparisonMonthChoice) months.add(comparisonMonthChoice);
    if (comparisonYearChoice) years.add(comparisonYearChoice);
    return {
      plantComparisonMonthOptions: (months.size ? [...months].sort().reverse() : [monthKey(dataState.updatedAt)])
        .map((key) => [key, formatMonthYear(new Date(`${key}-01T00:00:00`), lang)] as const),
      plantComparisonYearOptions: years.size ? [...years].sort().reverse() : [String(dataState.updatedAt.getFullYear())],
    };
  }, [comparisonMonthChoice, comparisonYearChoice, comparisonPlantCache, comparisonSelection.plantIds, dataState.dailyRows, dataState.gridDays, dataState.rows, dataState.updatedAt, lang]);

  const plantComparisonMonth = plantComparisonMonthOptions.some(([key]) => key === comparisonMonthChoice)
    ? comparisonMonthChoice : plantComparisonMonthOptions[0][0];
  const plantComparisonYear = plantComparisonYearOptions.includes(comparisonYearChoice)
    ? comparisonYearChoice : plantComparisonYearOptions[0];
  const comparisonPeriod = plantComparisonMode === "monthly" ? plantComparisonYear : plantComparisonMonth;
  const currentComparison = useMemo(() => {
    if (comparisonResult?.mode !== plantComparisonMode || comparisonResult.period !== comparisonPeriod
      || !sameComparisonPlants(comparisonSelection.plantIds, comparisonResult.entries.map(({ plantId }) => plantId))) return null;
    return {
      ...comparisonResult,
      entries: comparisonResult.entries.map(({ plantId, data }) => ({
        plantId,
        data: data ? { ...data, scopes: plantId === dataState.plantId ? dataState.scopes : dataState.readablePlantScopes[plantId] ?? [] } : undefined,
      })),
    };
  }, [comparisonPeriod, comparisonResult, comparisonSelection.plantIds, dataState.plantId, dataState.scopes, dataState.readablePlantScopes, plantComparisonMode]);
  const footerUpdatedAt = (viewMode === "comparison"
    ? currentComparison?.entries.find(({ plantId }) => plantId === dataState.plantId)?.data?.sheetUpdatedAt
    : undefined) ?? dataState.sheetUpdatedAt;

  const loadComparison = async (forceReload = false) => {
    const ids = comparisonSelection.plantIds;
    const cache = new Map(forceReload ? undefined : comparisonPlantCache);
    const snapshots = await loadPlantComparisons(ids.filter((id) => !cache.has(id))).catch(() => []);
    for (const snapshot of snapshots) cache.set(snapshot.plantId, snapshot);

    setComparisonPlantCache(cache);
    setComparisonResult({
      mode: plantComparisonMode,
      period: comparisonPeriod,
      entries: ids.map((plantId) => ({ plantId, data: cache.get(plantId) })),
    });
  };

  const runPlantComparison = async () => {
    if (isPlantComparisonLoading || dataState.isRefreshing || comparisonSelection.plantIds.length < MIN_COMPARISON_PLANTS) return;
    if (plantComparisonMode === "monthly") setPlantComparisonYear(comparisonPeriod);
    else setPlantComparisonMonth(comparisonPeriod);
    setPlantComparisonLoading(true);
    try {
      await loadComparison();
    } finally {
      setPlantComparisonLoading(false);
    }
  };

  const isRefreshing = viewMode === "market" ? isMarketLoading : dataState.isRefreshing || isPlantComparisonLoading;
  const handleRefresh = async () => {
    if (viewMode === "market") {
      setMarketRefresh(value => value + 1);
      return;
    }
    if (isPlantComparisonLoading && viewMode === "comparison") return;
    if (viewMode !== "comparison" || !currentComparison) {
      if (await dataState.refresh()) {
        setComparisonPlantCache(new Map());
        setComparisonResult(null);
      }
      return;
    }

    setPlantComparisonLoading(true);
    try {
      await loadComparison(true);
    } finally {
      setPlantComparisonLoading(false);
    }
  };

  const monthlyCurrency = viewPresentation.monthly.currency;
  const dailyCurrency = viewPresentation.daily.currency;
  const totals = useMemo(() => {
    const latest = rows.at(-1);
    const production = rows.reduce((sum, row) => sum + row.production, 0);
    const productionSoldDisplay = sumRowsFromUah(rows, productionSoldUah, monthlyCurrency);
    const exported = rows.reduce((sum, row) => sum + exportTotal(row), 0);
    const exportedDay = rows.reduce((sum, row) => sum + row.exportDay, 0);
    const exportedNight = rows.reduce((sum, row) => sum + row.exportNight, 0);
    const exportPayoutKwhTotal = rows.reduce((sum, row) => sum + exportPayoutKwh(row), 0);
    const exportPayoutDisplay = sumRowsFromUah(rows, exportPayoutUah, monthlyCurrency);
    const imported = rows.reduce((sum, row) => sum + row.importTotal, 0);
    const importedDay = rows.reduce((sum, row) => sum + row.importDay, 0);
    const importedNight = rows.reduce((sum, row) => sum + row.importNight, 0);
    const consumed = rows.reduce((sum, row) => sum + row.consumedTotal, 0);
    const consumedDay = rows.reduce((sum, row) => sum + row.consumedDay, 0);
    const consumedNight = rows.reduce((sum, row) => sum + row.consumedNight, 0);
    const consumedCostDisplay = sumRowsFromUah(rows, (row) => row.consumedPayment, monthlyCurrency);
    const lossesDay = rows.reduce((sum, row) => sum + (row.lossesDay ?? 0), 0);
    const lossesNight = rows.reduce((sum, row) => sum + (row.lossesNight ?? 0), 0);
    const savings = rows.reduce((sum, row) => sum + row.electricitySavings, 0);
    const savingsDisplay = sumRowsFromUah(rows, (row) => row.electricitySavings, monthlyCurrency);
    const payments = rows.reduce((sum, row) => sum + row.electricityPayment, 0);
    const paymentsDisplay = sumRowsFromUah(rows, (row) => row.electricityPayment, monthlyCurrency);
    const launchDate = dataState.launchDate ?? rows[0]?.date;
    return {
      latest,
      production,
      productionSoldDisplay,
      exported,
      exportedDay,
      exportedNight,
      exportPayoutKwhTotal,
      exportPayoutDisplay,
      imported,
      importedDay,
      importedNight,
      consumed,
      consumedDay,
      consumedNight,
      consumedCostDisplay,
      lossesDay,
      lossesNight,
      savings,
      savingsDisplay,
      payments,
      paymentsDisplay,
      launchDate,
    };
  }, [dataState.launchDate, monthlyCurrency, monthlySourceRows, rows]);

  const investmentByMonth = useMemo(() => new Map(rows.map((row) => [
    row.month,
    totalInvestmentMoney({
      spendings: dataState.spendings,
      currency: monthlyCurrency,
      spendingUsdRate: (spending) => spendingUsdRateById.get(spending.id) ?? 1,
      throughMonth: row.date,
    }),
  ] as const)), [dataState.spendings, monthlyCurrency, rows, spendingUsdRateById]);

  const cumulativeRoiPercent = useMemo(() => {
    const latestRow = rows.at(-1);
    const investment = latestRow ? investmentByMonth.get(latestRow.month) ?? 0 : 0;
    return investment > 0 ? (sumRowsRoiMoney(rows, monthlyCurrency) / investment) * 100 : 0;
  }, [investmentByMonth, monthlyCurrency, rows]);

  const dailyInvestmentByDay = useMemo(() => new Map(dailyRows.map((row) => [
    row.month,
    totalInvestmentMoney({
      spendings: dataState.spendings,
      currency: dailyCurrency,
      spendingUsdRate: (spending) => spendingUsdRateById.get(spending.id) ?? 1,
      throughMonth: row.date,
    }),
  ] as const)), [dailyCurrency, dailyRows, dataState.spendings, spendingUsdRateById]);

  const dailyRangeRoiPercent = useMemo(() => {
    const latestRow = dailyRows.at(-1);
    if (!latestRow) return 0;
    const investment = dailyInvestmentByDay.get(latestRow.month) ?? 0;
    return investment > 0 ? (sumRowsRoiMoney(dailyRows, dailyCurrency) / investment) * 100 : 0;
  }, [dailyCurrency, dailyInvestmentByDay, dailyRows]);

  const payback = useMemo(() => {
    return calculatePayback({
      rows,
      currency: monthlyCurrency,
      launchDate: totals.launchDate,
      spendings: dataState.spendings,
      spendingUsdRate: (spending) => spendingUsdRateById.get(spending.id) ?? 1,
    });
  }, [dataState.spendings, monthlyCurrency, rows, spendingUsdRateById, totals.launchDate]);

  const monthlyEstimateAsOf = useMemo(
    () => dataState.sheetUpdatedAt ?? new Date(),
    [dataState.sheetUpdatedAt],
  );
  const forecastCoordinate = useMemo(() => averageCoordinate(dataState.pvs), [dataState.pvs]);

  const forecast = useMemo(() => {
    if (dataState.projectionIssue === "invalid-history") return null;
    const today = new Date();
    const forecastAsOf = dataState.sheetUpdatedAt ?? today;
    return calculateForecast({
      rows: monthlySourceRows,
      currency: monthlyCurrency,
      today,
      projectMonthValue: (value, date) => forecastMonthValue(value, date, forecastAsOf, forecastCoordinate),
      projectProductionValue: (value, date) => forecastProductionValue(
        value,
        date,
        forecastAsOf,
        dataState.projection,
        monthlySourceRows,
        dataState.launchDate,
        forecastCoordinate,
      ),
    });
  }, [dataState.launchDate, dataState.projection, dataState.projectionIssue, dataState.sheetUpdatedAt, forecastCoordinate, monthlyCurrency, monthlySourceRows]);
  const financeForecast = forecast && sameMonth(forecast.row.date, new Date()) && sameMonth(forecast.row.date, monthlyEstimateAsOf)
    ? forecast
    : undefined

  const commercialEndRecovery = useMemo(() => {
    if (!payback || dataState.projectionIssue === "invalid-history") return null;
    const today = new Date();
    const currentMonthForecast = forecast && sameMonth(forecast.row.date, today)
      ? { date: forecast.row.date, recovery: forecast.roi }
      : undefined;
    return calculateCommercialEndRecovery({
      rows: monthlySourceRows,
      payback,
      currency: monthlyCurrency,
      commercialDate: dataState.commercialDate,
      launchDate: totals.launchDate,
      endDate: COMMERCIAL_PERIOD_END_DATE,
      projection: dataState.projection,
      tariffRows: dataState.rows,
      electricHeatingThresholdKwh: dataState.electricHeatingThresholdKwh,
      tariffOverrides,
      currentMonthForecast,
      today,
    });
  }, [dataState.commercialDate, dataState.electricHeatingThresholdKwh, dataState.projection, dataState.projectionIssue, dataState.rows, forecast, monthlyCurrency, monthlySourceRows, payback, tariffOverrides, totals.launchDate]);

  const showPlaceholders = dataState.isLoading;
  useEffect(() => {
    if (showPlaceholders) return undefined;

    const pending: ViewMode[] = ["comparison", "daily"];
    let cancelled = false;
    let idleHandle: number | undefined;
    let timeoutHandle: number | undefined;

    const schedule = () => {
      if (cancelled || pending.length === 0) return;
      if ("requestIdleCallback" in window) {
        idleHandle = window.requestIdleCallback(mountNext, { timeout: 1500 });
      } else {
        timeoutHandle = setTimeout(mountNext, 250);
      }
    };
    const mountNext = () => {
      if (cancelled) return;
      const nextViewMode = pending.shift();
      if (!nextViewMode) return;
      React.startTransition(() => {
        setMountedViewModes((current) => current.has(nextViewMode) ? current : new Set([...current, nextViewMode]));
      });
      schedule();
    };

    schedule();
    return () => {
      cancelled = true;
      if (idleHandle !== undefined) window.cancelIdleCallback(idleHandle);
      if (timeoutHandle !== undefined) window.clearTimeout(timeoutHandle);
    };
  }, [showPlaceholders]);

  const infoModalContent = useMemo(() => {
    if (typeof infoModal === "object" && infoModal?.kind === "importSplit") {
      const row = infoModal.row;
      return {
        title: `${t.import} · ${row.month}`,
        body: (
          <ChartInspector
            hint=""
            selection={{
              month: "",
              hideHeader: true,
              items: [
                {
                  label: t.total,
                  color: colors.ink,
                  value: formatKwh(row.importTotal, lang),
                  cells: [formatKwh(row.importTotal, lang)],
                },
                {
                  label: t.day,
                  color: colors.blue,
                  value: formatKwh(row.importDay, lang),
                  cells: [formatKwh(row.importDay, lang)],
                },
                {
                  label: t.night,
                  color: colors.indigo,
                  value: formatKwh(row.importNight, lang),
                  cells: [formatKwh(row.importNight, lang)],
                },
              ],
            }}
          />
        ),
      };
    }
    if (typeof infoModal === "object" && infoModal?.kind === "exportSplit") {
      const row = infoModal.row;
      return {
        title: `${t.export} · ${row.month}`,
        body: (
          <ChartInspector
            hint=""
            selection={{
              month: "",
              hideHeader: true,
              items: [
                {
                  label: t.total,
                  color: colors.ink,
                  value: formatKwh(exportTotal(row), lang),
                  cells: [formatKwh(exportTotal(row), lang)],
                },
                {
                  label: t.day,
                  color: colors.blue,
                  value: formatKwh(row.exportDay, lang),
                  cells: [formatKwh(row.exportDay, lang)],
                },
                {
                  label: t.night,
                  color: colors.indigo,
                  value: formatKwh(row.exportNight, lang),
                  cells: [formatKwh(row.exportNight, lang)],
                },
              ],
            }}
          />
        ),
      };
    }
    if (typeof infoModal === "object" && infoModal?.kind === "consumedSplit") {
      const row = infoModal.row;
      return {
        title: `${t.consumed} · ${row.month}`,
        body: (
          <ConsumedInfo
            t={t}
            lang={lang}
            currency={currency}
            rows={[row]}
          />
        ),
      };
    }
    if (typeof infoModal === "object" && infoModal?.kind === "consumedTotals") {
      return {
        title: `${t.consumed} · ${t.total}`,
        body: (
          <ConsumedInfo
            t={t}
            lang={lang}
            currency={currency}
            rows={infoModal.rows}
          />
        ),
      };
    }
    if (typeof infoModal === "object" && infoModal?.kind === "lossesSplit") {
      const row = infoModal.row;
      return {
        title: `${t.losses} · ${row.month}`,
        body: (
          <>
            <ChartInspector
              hint=""
              selection={{
                month: "",
                hideHeader: true,
                items: [
                  {
                    label: t.total,
                    color: colors.ink,
                    value: formatKwh(lossesTotal(row), lang),
                    cells: [formatKwh(lossesTotal(row), lang)],
                  },
                  {
                    label: t.day,
                    color: colors.orange,
                    value: formatKwh(row.lossesDay ?? 0, lang),
                    cells: [formatKwh(row.lossesDay ?? 0, lang)],
                  },
                  {
                    label: t.night,
                    color: colors.rose,
                    value: formatKwh(row.lossesNight ?? 0, lang),
                    cells: [formatKwh(row.lossesNight ?? 0, lang)],
                  },
                ],
              }}
            />
            <p>{t.lossesInfo}</p>
          </>
        ),
      };
    }
    if (typeof infoModal === "object" && infoModal?.kind === "exportPrice") {
      const row = infoModal.row;
      const grossDayPrice = moneyFromUah(row.exportPriceDay, currency, row.usdRate);
      const grossNightPrice = moneyFromUah(row.exportPriceNight, currency, row.usdRate);
      const netDayPrice = moneyFromUah(netExportPrice(row), currency, row.usdRate);
      const netNightPrice = moneyFromUah(netExportNightPrice(row), currency, row.usdRate);
      return {
        title: `${t.exportPrice} · ${row.month}`,
        body: (
          <ExportPricePopupInfo
            t={t}
            grossDay={formatDisplayMoney(grossDayPrice, currency, lang)}
            grossNight={formatDisplayMoney(grossNightPrice, currency, lang)}
            netDay={formatDisplayMoney(netDayPrice, currency, lang)}
            netNight={formatDisplayMoney(netNightPrice, currency, lang)}
            personalIncomeTax={`${formatNumber(row.exportPersonalIncomeTax, 2, 2)}%`}
            military={`${formatNumber(row.exportMilitary, 2, 2)}%`}
          />
        ),
      };
    }
    if (typeof infoModal === "object" && infoModal?.kind === "roiCalc") {
      const row = infoModal.row;
      return {
        title: `${t.roi} · ${row.month}`,
        body: (
          <UnifiedRoiInfo
            row={row}
            commercialDate={dataState.commercialDate}
            dailyRows={dataState.dailyRows}
            t={t}
            currency={currency}
            lang={lang}
          />
        ),
      };
    }
    if (typeof infoModal === "object" && infoModal?.kind === "utilityMeter") {
      const row = infoModal.row;
      if (!row.utilityMeter) return { title: t.utilityMeter, body: "" };
      return {
        title: `${t.utilityMeter} · ${row.month}`,
        body: <UtilityMeterInfo row={row} t={t} lang={lang} />,
      };
    }
    if (typeof infoModal === "object" && infoModal?.kind === "fines") {
      const fines = finesByMonth?.get(monthKey(infoModal.row.date));
      return {
        title: `${paymentCopy(lang).fines} · ${infoModal.row.month}`,
        body: fines ? (
          <FinesDetails
            fines={fines}
            lang={lang}
            convertedTotal={currency === "UAH" ? undefined : formatUahMoney(fines.totalKop / 100, currency, lang, infoModal.row.usdRate)}
          />
        ) : "",
      };
    }
    if (typeof infoModal === "object" && infoModal?.kind === "financeSummary") {
      const financeRow = infoModal.row;
      const spendings = financeRow
        ? dataState.spendings.filter((spending) => monthKey(spending.date) === monthKey(financeRow.date))
        : [];
      return {
        title: t.finance,
        body: (
          <div className="info-stack">
            <section className="info-modal-section">
              <h3>{t.payment}</h3>
              <p>{t.netPaymentIntro}</p>
            </section>
            {financeRow && spendings.length ? (
              <section className="info-modal-section">
                <h3>{t.expenses} · {formatPeriodLabel(financeRow, lang)}</h3>
                <ExpensesInfo
                  t={t}
                  lang={lang}
                  currency={currency}
                  spendings={spendings}
                  spendingUsdRateById={spendingUsdRateById}
                />
              </section>
            ) : null}
          </div>
        ),
      };
    }
    if (typeof infoModal === "object" && infoModal?.kind === "chartInfo") {
      return {
        title: infoModal.title,
        body: infoModal.body,
      };
    }
    if (infoModal === "finesInfo") {
      return { title: paymentCopy(lang).fines, body: <FinesInfo lang={lang} /> };
    }
    if (infoModal === "netPayment") {
      return {
        title: t.netPayment,
        body: (
          <div className="info-stack">
            <section className="info-modal-section">
              <p>{t.netPaymentIntro}</p>
            </section>
            <section className="info-modal-section">
              <h3>{t.importExceedsExport}</h3>
              <p>{t.exportOffsetsImport}</p>
              <CalculationTraceRows
                rows={[
                  { label: t.remainingImport, value: t.netPaymentImportEnergyFormula },
                  { label: t.day, value: t.netPaymentImportDayFormula, tone: "day" },
                  { label: t.night, value: t.netPaymentImportNightFormula, tone: "night" },
                  { label: t.netPayment, value: t.netPaymentImportMoneyFormula },
                ]}
              />
              <p>{t.netPaymentTierInfo}</p>
            </section>
            <section className="info-modal-section">
              <h3>{t.exportExceedsImport}</h3>
              <p>{t.netSurplusKeepsSplit}</p>
              <p>{t.exportPriceInput}: {t.netExportPrice} ({t.personalIncomeTax} + {t.militaryTax}).</p>
              <CalculationTraceRows
                rows={[
                  { label: t.netSurplus, value: t.netPaymentExportEnergyFormula },
                  { label: t.day, value: t.netPaymentExportDayFormula, tone: "day" },
                  { label: t.night, value: t.netPaymentExportNightFormula, tone: "night" },
                  { label: t.netPayment, value: t.netPaymentExportMoneyFormula },
                ]}
              />
            </section>
            <section className="info-modal-section">
              <h3>{t.beforeCommercialDate}</h3>
              <p>{t.preCommercialPaymentInfo}</p>
              <CalculationTraceRows
                rows={[
                  { label: t.day, value: t.preCommercialDayFormula, tone: "day" },
                  { label: t.night, value: t.preCommercialNightFormula, tone: "night" },
                  { label: t.netPayment, value: t.preCommercialPaymentFormula },
                ]}
              />
              <p>{t.transitionPaymentInfo}</p>
            </section>
            <section className="info-modal-section">
              <p>{t.netPaymentRoiHint}</p>
            </section>
          </div>
        ),
      };
    }
    if (infoModal === "usdRate") return { title: "USD/UAH", body: t.usdRateInfo };
    if (infoModal === "importPrice") return { title: t.importPrices, body: t.importPriceInfo };
    if (infoModal === "roi") {
      return {
        title: t.roi,
        body: (
          <div className="info-stack">
            <section className="info-modal-section">
              <p>{t.roiIntro}</p>
              <CalculationTraceRows
                rows={[
                  { label: t.day, value: t.roiDayCostFormula, tone: "day" },
                  { label: t.night, value: t.roiNightCostFormula, tone: "night" },
                  { label: t.electricityCostWithoutSolar, value: t.roiCostFormula },
                  { label: t.roi, value: t.roiFormula },
                ]}
              />
            </section>
            <section className="info-modal-section">
              <h3>{t.importExceedsExport}</h3>
              <p>{t.roiImportEffect}</p>
            </section>
            <section className="info-modal-section">
              <h3>{t.exportExceedsImport}</h3>
              <p>{t.roiExportEffect}</p>
            </section>
            <section className="info-modal-section">
              <h3>{t.beforeCommercialDate}</h3>
              <p>{t.roiPreCommercialInfo}</p>
            </section>
            <section className="info-modal-section">
              <p>{t.roiTierInfo}</p>
            </section>
          </div>
        ),
      };
    }
    if (infoModal === "investmentDetails") {
      const fields = dataState.pvs;
      return {
        title: t.plantInformation,
        body: (
          <div className="info-stack">
            <section className="info-modal-section">
              {dataState.commercialDate ? <p>{t.plantWorksInfo}</p> : null}
              <ChartInspector
                hint=""
                selection={{
                  month: "",
                  hideHeader: true,
                  columns: [t.date],
                  columnWidths: ["44%", "56%"],
                  items: [
                    {
                      label: t.launchDate,
                      color: colors.green,
                      value: totals.launchDate ? formatLaunchDate(totals.launchDate, lang) : "-",
                      cells: totals.launchDate
                        ? [<StackedDateValue date={formatLaunchDate(totals.launchDate, lang)} duration={formatCompactDateDistance(totals.launchDate, lang)} durationBold={false} />]
                        : ["-"],
                    },
                    ...(dataState.commercialDate ? [
                      {
                        label: t.commercialDate,
                        color: colors.blue,
                        value: formatLaunchDate(dataState.commercialDate, lang),
                        cells: [<StackedDateValue date={formatLaunchDate(dataState.commercialDate, lang)} duration={formatCompactDateDistance(dataState.commercialDate, lang)} durationBold={false} />],
                      },
                      {
                        label: t.commercialEndDate,
                        color: colors.ink,
                        value: formatLaunchDate(COMMERCIAL_PERIOD_END_DATE, lang),
                        cells: [
                          <StackedDateValue
                            date={formatLaunchDate(COMMERCIAL_PERIOD_END_DATE, lang)}
                            duration={formatCompactDateDistance(COMMERCIAL_PERIOD_END_DATE, lang)}
                            durationBold={false}
                          />,
                        ],
                      },
                    ] : []),
                  ],
                }}
              />
            </section>
            <section className="info-modal-section">
              <h3>{t.investmentDetailsSection}</h3>
              <InvestmentBreakdown
                t={t}
                lang={lang}
                spendings={dataState.spendings}
                spendingUsdRateById={spendingUsdRateById}
              />
            </section>
            {fields.length > 0 ? (
              <section className="info-modal-section">
                <h3>{t.pvgisFields} ({fields.length})</h3>
                <div className="info-stack">
                  {fields.map((field, index) => (
                    <PvSpecTable
                      field={field}
                      t={t}
                      lang={lang}
                      showLocation={hasLocationScope(dataState.scopes)}
                      title={lang === "uk" ? `Поле ${index + 1}` : `Field ${index + 1}`}
                      key={field.id}
                    />
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        ),
      };
    }
    if (infoModal === "investmentForecast") {
      const details = commercialEndRecovery?.details;
      const sourceLabel = details?.annualProduction.source === "pvgis"
        ? t.pvgisSource
        : details?.annualProduction.source === "pvgis-adjusted"
          ? t.pvgisAdjustedSource
        : details?.annualProduction.source === "all-time-data"
          ? t.allTimeDataSource
          : t.actualFallbackSource;
      return {
        title: t.forecast,
        body: (
          <div className="info-stack">
            {dataState.projectionIssue === "invalid-history" ? <div className="notice projection-warning">{t.invalidPvHistory}</div> : null}
            {forecast ? (
              <section className="info-modal-section">
                <h3>{t.currentMonth}</h3>
                <ChartInspector
                  hint=""
                  selection={{
                    month: formatMonthRangeValue(monthKey(forecast.row.date), lang),
                    columns: [t.forecast, t.soFar],
                    columnWidths: ["32%", "34%", "34%"],
                    items: [
                      {
                        label: t.production,
                        color: colors.amber,
                        value: formatKwh(forecast.production, lang),
                        cells: [formatKwh(forecast.production, lang), formatKwh(forecast.row.production, lang)],
                      },
                      {
                        label: t.roi,
                        color: colors.mint,
                        value: formatDisplayMoney(forecast.roi, currency, lang),
                        cells: [
                          formatDisplayMoney(forecast.roi, currency, lang),
                          formatDisplayMoney(rowRoiMoney(forecast.row, currency), currency, lang),
                        ],
                      },
                      {
                        label: t.income,
                        color: colors.green,
                        value: formatDisplayMoney(forecast.income, currency, lang),
                        cells: [
                          formatDisplayMoney(forecast.income, currency, lang),
                          formatDisplayMoney(moneyFromUah(forecast.row.electricityPayment, currency, forecast.row.usdRate), currency, lang),
                        ],
                      },
                    ],
                  }}
                />
                <p>{t.forecastInfo}</p>
              </section>
            ) : null}
            {commercialEndRecovery ? (
              <section className="info-modal-section">
                <h3>{t.investmentRecoveryForecast}</h3>
                <p>
                  {dataState.commercialDate
                    ? details?.annualConsumption.source === "all-time-data"
                      ? t.commercialRecoveryHistoryCalcInfo
                      : t.commercialRecoveryCalcInfo
                    : details?.annualConsumption.source === "all-time-data"
                      ? t.nonCommercialRecoveryHistoryCalcInfo
                      : t.nonCommercialRecoveryCalcInfo}
                </p>
                {!dataState.commercialDate ? (
                  <p>{details?.selfConsumptionSource === "history" ? t.solarSelfConsumptionHistoryInfo : t.solarSelfConsumptionUpperBoundInfo}</p>
                ) : null}
                {dataState.commercialDate ? (
                  <MathInfo
                    rows={[
                      {
                        label: t.recoverableByCommercialEnd,
                        value: (
                          <>
                            <FormulaResult>{formatDisplayMoney(commercialEndRecovery.recovered, currency, lang)}</FormulaResult>{" "}
                            ({formatNumber(commercialEndRecovery.progress)}%)
                          </>
                        ),
                      },
                    ]}
                  />
                ) : null}
                {details ? (
                  <>
                    <ChartInspector
                      hint=""
                      selection={{
                        month: t.annualProduction,
                        columns: [t.value],
                        items: [
                          {
                            label: t.total,
                            color: colors.ink,
                            value: formatKwh(details.annualProduction.kwh, lang),
                            cells: [formatKwh(details.annualProduction.kwh, lang)],
                          },
                          {
                            label: t.productionSource,
                            color: colors.blue,
                            value: sourceLabel,
                            cells: [sourceLabel],
                          },
                        ],
                      }}
                    />
                    <ChartInspector
                      hint=""
                      selection={{
                        month: t.annualConsumption,
                        columns: [t.energy, t.value],
                        items: [
                          {
                            label: t.day,
                            color: colors.blue,
                            value: formatKwh(details.annualConsumption.dayKwh, lang),
                            cells: [
                              formatKwh(details.annualConsumption.dayKwh, lang),
                              formatDisplayMoney(details.annualConsumption.dayValue, currency, lang),
                            ],
                          },
                          {
                            label: t.night,
                            color: colors.indigo,
                            value: formatKwh(details.annualConsumption.nightKwh, lang),
                            cells: [
                              formatKwh(details.annualConsumption.nightKwh, lang),
                              formatDisplayMoney(details.annualConsumption.nightValue, currency, lang),
                            ],
                          },
                          {
                            label: t.total,
                            color: colors.ink,
                            value: formatKwh(details.annualConsumption.totalKwh, lang),
                            cells: [
                              formatKwh(details.annualConsumption.totalKwh, lang),
                              formatDisplayMoney(details.annualConsumption.totalValue, currency, lang),
                            ],
                          },
                        ],
                      }}
                    />
                    {dataState.commercialDate ? (
                      <ChartInspector
                        hint=""
                        selection={{
                          month: t.annualSurplus,
                          columns: [t.value],
                          items: [
                            {
                              label: t.total,
                              color: colors.ink,
                              value: formatKwh(details.annualSurplus.kwh, lang),
                              cells: [formatKwh(details.annualSurplus.kwh, lang)],
                            },
                            {
                              label: t.surplusValue,
                              color: colors.green,
                              value: formatDisplayMoney(details.annualSurplus.value, currency, lang),
                              cells: [formatDisplayMoney(details.annualSurplus.value, currency, lang)],
                            },
                          ],
                        }}
                      />
                    ) : null}
                  </>
                ) : null}
                <ChartInspector
                  hint=""
                  selection={{
                    month: t.paybackForecast,
                    columns: [t.value],
                    items: [
                      {
                        label: t.paybackDate,
                        color: colors.blue,
                        value: commercialEndRecovery.roiDate
                          ? `${formatLaunchDate(commercialEndRecovery.roiDate, lang)}${commercialEndRecovery.roiRemainingDuration
                            ? ` ${formatCompactActiveDuration(commercialEndRecovery.roiRemainingDuration, lang)}`
                            : ""}`
                          : "-",
                        cells: [commercialEndRecovery.roiDate
                          ? <StackedDateValue
                              date={formatLaunchDate(commercialEndRecovery.roiDate, lang)}
                              duration={commercialEndRecovery.roiRemainingDuration
                                ? formatCompactActiveDuration(commercialEndRecovery.roiRemainingDuration, lang)
                                : undefined}
                              durationBold={false}
                            />
                          : "-"],
                      },
                      ...(commercialEndRecovery.roiDuration ? [{
                        label: t.totalPaybackTime,
                        color: colors.ink,
                        value: formatActiveDuration(commercialEndRecovery.roiDuration, lang),
                        cells: [formatActiveDuration(commercialEndRecovery.roiDuration, lang)],
                      }] : []),
                    ],
                  }}
                />
              </section>
            ) : null}
          </div>
        ),
      };
    }
    if (infoModal === "productionExport") {
      const productionValue = formatKwh(totals.production, lang);
      const soldValue = formatDisplayMoney(totals.productionSoldDisplay, currency, lang);
      const exportValue = formatKwh(totals.exported, lang);
      const paidExportValue = formatKwh(totals.exportPayoutKwhTotal, lang);
      const payoutValue = formatDisplayMoney(totals.exportPayoutDisplay, currency, lang);
      return {
        title: t.productionAndExport,
        body: (
          <div className="info-stack">
            <section className="info-modal-section">
              <h3>{t.expectedProduction}</h3>
              <p>{t.pvgisInfo}</p>
            </section>
            <section className="info-modal-section">
              <h3>{t.actualProduction}</h3>
              <p>
                {lang === "uk" ? (
                  <>Якби вся генерація <strong>{productionValue}</strong> була продана, вона коштувала б <strong>{soldValue}</strong>. {t.totalProductionCostInfoDetails}</>
                ) : (
                  <>If the full <strong>{productionValue}</strong> production had been sold, it would have been worth <strong>{soldValue}</strong>. {t.totalProductionCostInfoDetails}</>
                )}
              </p>
            </section>
            <section className="info-modal-section">
              <h3>{t.export}</h3>
              <p>
                {lang === "uk" ? (
                  <>Усього експортовано <strong>{exportValue}</strong>. З них <strong>{paidExportValue}</strong> чистого надлишку принесли <strong>{payoutValue}</strong>. {t.totalExportCostInfoDetails}</>
                ) : (
                  <><strong>{exportValue}</strong> was exported to the grid. Of that, <strong>{paidExportValue}</strong> net surplus earned <strong>{payoutValue}</strong>. {t.totalExportCostInfoDetails}</>
                )}
              </p>
              <DayNightInfo t={t} lang={lang} day={totals.exportedDay} night={totals.exportedNight} />
            </section>
          </div>
        ),
      };
    }
    if (infoModal === "totalConsumption") {
      const consumptionValue = formatKwh(totals.consumed, lang);
      const costValue = formatDisplayMoney(totals.consumedCostDisplay, currency, lang);
      return {
        title: t.consumptionMix,
        body: (
          <div className="info-stack">
            <section className="info-modal-section">
              <p>
                {lang === "uk" ? (
                  <>Якби все споживання <strong>{consumptionValue}</strong> було імпортовано з мережі, воно коштувало б <strong>{costValue}</strong>. {t.totalConsumptionCostInfoDetails}</>
                ) : (
                  <>If the full <strong>{consumptionValue}</strong> consumption had been imported from the grid, it would have cost <strong>{costValue}</strong>. {t.totalConsumptionCostInfoDetails}</>
                )}
              </p>
              <ConsumedInfo t={t} lang={lang} currency={currency} rows={rows} />
            </section>
            <WithoutPlantConsumptionInfo t={t} lang={lang} currency={currency} rows={rows} />
          </div>
        ),
      };
    }
    return null;
  }, [
    currency,
    dataState.commercialDate,
    dataState.dailyRows,
    dataState.launchDate,
    dataState.spendings,
    commercialEndRecovery,
    forecast,
    infoModal,
    lang,
    payback,
    spendingUsdRateById,
    t,
    totals.exportPayoutDisplay,
    totals.exportPayoutKwhTotal,
    totals.exported,
    totals.exportedDay,
    totals.exportedNight,
    totals.imported,
    totals.importedDay,
    totals.importedNight,
    totals.production,
    totals.productionSoldDisplay,
    totals.consumed,
    totals.consumedCostDisplay,
    rows,
  ]);

  return (
    <LanguageContext.Provider value={lang}>
    <main className={`app-shell dashboard-view-mode-${viewMode}${IS_HA_MODE ? " ha-mode" : ""}`}>
      <section className="content">
        <DashboardToolbar
          variant="desktop"
          t={t}
          lang={lang}
          setLang={setAppLang}
          currency={currency}
          setCurrency={setAppCurrency}
          viewMode={viewMode}
          setViewMode={selectViewMode}
          viewOptions={viewOptions}
          range={range}
          setRange={setRange}
          monthOptions={monthOptions}
          rangeFromMonth={rangeFromMonth}
          rangeToMonth={rangeToMonth}
          setRangeFromMonth={setRangeFromMonth}
          setRangeToMonth={setRangeToMonth}
          dailyRange={dailyRange}
          setDailyRange={setDailyRange}
          dailyFromDate={dailyFromDate}
          dailyToDate={dailyToDate}
          setDailyFromDate={setDailyFromDate}
          setDailyToDate={setDailyToDate}
          dailyDateBounds={dailyDateBounds}
          isRefreshing={isRefreshing}
          refresh={handleRefresh}
          isLoading={showPlaceholders}
          onSignOut={onSignOut}
          showPlantSelector={canSelectPortalPlant}
          isPlantSelectorOpen={isPortalPlantSelectorOpen}
          onPlantSelectorOpen={openPortalPlantSelector}
        />

        {viewMode === "monthly" || viewMode === "daily" ? (
          <DashboardToolbar
            variant="mobile"
            t={t}
            lang={lang}
            currency={currency}
            viewMode={viewMode}
            setViewMode={selectViewMode}
            viewOptions={["monthly", "daily"]}
            range={range}
            setRange={setRange}
            monthOptions={monthOptions}
            rangeFromMonth={rangeFromMonth}
            rangeToMonth={rangeToMonth}
            setRangeFromMonth={setRangeFromMonth}
            setRangeToMonth={setRangeToMonth}
            dailyRange={dailyRange}
            setDailyRange={setDailyRange}
            dailyFromDate={dailyFromDate}
            dailyToDate={dailyToDate}
            setDailyFromDate={setDailyFromDate}
            setDailyToDate={setDailyToDate}
            dailyDateBounds={dailyDateBounds}
            isRefreshing={dataState.isRefreshing || isPlantComparisonLoading}
            isLoading={showPlaceholders}
          />
        ) : null}

        {viewMode !== "market" && dataState.error && (
          <div className="notice">
            <strong>{t.sourceWarning}</strong>
            <small>{dataState.error}</small>
          </div>
        )}

        {mountedViewModes.has("market") ? (
          <div className={`dashboard-view${viewMode === "market" ? "" : " is-inactive"}`} aria-hidden={viewMode !== "market"}>
            <PreservedView dependencies={[lang, marketRefresh]}>
              <MarketPricesView lang={lang} t={t} refresh={marketRefresh} onLoadingChange={setMarketLoading} />
            </PreservedView>
          </div>
        ) : null}
        {mountedViewModes.has("daily") ? (() => {
          const { lang, currency } = viewPresentation.daily;
          const t = i18n[lang];
          return (
        <LanguageContext.Provider value={lang}>
        <div className={`dashboard-view${viewMode === "daily" ? "" : " is-inactive"}`} aria-hidden={viewMode !== "daily"}>
          <PreservedView dependencies={[
            showPlaceholders,
            dailyRows,
            dataState.dailyRows,
            gridDays,
            selectedDailyBounds,
            firstDay,
            secondDay,
            isDailyCompareOpen,
            recordsPeriod,
            t,
            currency,
            lang,
            dailyInvestmentByDay,
            dailyRangeRoiPercent,
            dataState.launchDate,
            dataState.capacityKwp,
            dataState.projection,
            dataState.projectionIssue,
          ]}>
          {showPlaceholders ? (
            <DailyPageSkeleton currency={currency} />
          ) : (
            <DailyDashboard
              rows={dailyRows}
              allRows={dataState.dailyRows}
              gridDays={gridDays}
              gridBounds={selectedDailyBounds}
              onChartInfo={openChartInfo}
              firstDay={firstDay}
              secondDay={secondDay}
              setFirstDay={setFirstDay}
              setSecondDay={setSecondDay}
              isCompareOpen={isDailyCompareOpen}
              setCompareOpen={setDailyCompareOpen}
              onRecordsOpen={() => setRecordsPeriod("daily")}
              isRecordsOpen={recordsPeriod === "daily"}
              t={t}
              currency={currency}
              lang={lang}
              investmentByDay={dailyInvestmentByDay}
              selectedRangeRoiPercent={dailyRangeRoiPercent}
              launchDate={dataState.launchDate}
              capacityKwp={dataState.capacityKwp}
              projection={dataState.projection}
              projectionIssue={dataState.projectionIssue}
              onUsdRateInfo={() => setInfoModal("usdRate")}
              onImportPriceInfo={() => setInfoModal("importPrice")}
              onNetPaymentHeaderInfo={() => setInfoModal("netPayment")}
              onRoiInfo={() => setInfoModal("roi")}
              onImportSplitInfo={(row) => setInfoModal({ kind: "importSplit", row })}
              onExportSplitInfo={(row) => setInfoModal({ kind: "exportSplit", row })}
              onConsumedSplitInfo={(row) => setInfoModal({ kind: "consumedSplit", row })}
              onConsumedTotalsInfo={(rows) => setInfoModal({ kind: "consumedTotals", rows })}
              onLossesSplitInfo={(row) => setInfoModal({ kind: "lossesSplit", row })}
              onExportPriceInfo={(row) => setInfoModal({ kind: "exportPrice", row })}
              onRoiValueInfo={(row) => setInfoModal({ kind: "roiCalc", row })}
            />
          )}
          </PreservedView>
        </div>
        </LanguageContext.Provider>
          );
        })() : null}
        {mountedViewModes.has("comparison") ? (() => {
          const { lang, currency } = viewPresentation.comparison;
          const t = i18n[lang];
          return (
        <LanguageContext.Provider value={lang}>
        <div className={`dashboard-view${viewMode === "comparison" ? "" : " is-inactive"}`} aria-hidden={viewMode !== "comparison"}>
          <PreservedView dependencies={[
            showPlaceholders,
            dataState.plantId,
            dataState.readablePlantIds,
            readablePlantOptions,
            comparisonSelection,
            plantComparisonMode,
            plantComparisonMonth,
            plantComparisonMonthOptions,
            plantComparisonYear,
            plantComparisonYearOptions,
            currentComparison,
            dataState.isRefreshing,
            isPlantComparisonLoading,
            t,
            currency,
            lang,
          ]}>
          {showPlaceholders ? (
            <PlantComparisonPageSkeleton />
          ) : dataState.readablePlantIds.length ? (
            <PlantComparisonSection
              activePlantId={dataState.plantId}
              availablePlantIds={readablePlantOptions}
              selection={comparisonSelection}
              plantComparisonMode={plantComparisonMode}
              plantComparisonMonth={plantComparisonMonth}
              plantComparisonMonthOptions={plantComparisonMonthOptions}
              plantComparisonYear={plantComparisonYear}
              plantComparisonYearOptions={plantComparisonYearOptions}
              onSelectionChange={setComparisonDraft}
              setPlantComparisonMode={setPlantComparisonMode}
              setPlantComparisonMonth={setPlantComparisonMonth}
              setPlantComparisonYear={setPlantComparisonYear}
              onCompare={runPlantComparison}
              result={currentComparison}
              isLoading={isPlantComparisonLoading || dataState.isRefreshing}
              t={t}
              currency={currency}
              lang={lang}
              onDeltaInfo={(title, body) => setInfoModal({ kind: "chartInfo", title, body })}
            />
          ) : (
            <div className="notice">
              <strong>{t.plantComparison}</strong>
              <small>{t.comparisonUnavailable}</small>
            </div>
          )}
          </PreservedView>
        </div>
        </LanguageContext.Provider>
          );
        })() : null}
        {(() => {
          const { lang, currency } = viewPresentation.monthly;
          const t = i18n[lang];
          return (
        <LanguageContext.Provider value={lang}>
        <div className={`dashboard-view${viewMode === "monthly" ? "" : " is-inactive"}`} aria-hidden={viewMode !== "monthly"}>
          <PreservedView dependencies={[
            showPlaceholders,
            monthlySourceRows,
            firstMonth,
            secondMonth,
            isMonthlyCompareOpen,
            recordsPeriod,
            t,
            currency,
            lang,
            projectedProductionTotal,
            productionProjection,
            rows,
            totals,
            payback,
            financeSummaryRow,
            financeForecast,
            investmentByMonth,
            cumulativeRoiPercent,
            tariffOverrideMonths,
            tariffScenarioCells,
            dataState.rows,
            monthlyProductionCapacity,
            monthlyEstimateAsOf,
            gridDays,
            selectedMonthBounds,
            finesByMonth,
            payments.isLoading,
            paidMonths,
          ]}>
          <>
        <PeriodCompareModal
          period="monthly"
          rows={monthlySourceRows}
          firstValue={firstMonth}
          secondValue={secondMonth}
          setFirstValue={setFirstMonth}
          setSecondValue={setSecondMonth}
          isOpen={isMonthlyCompareOpen}
          setOpen={setMonthlyCompareOpen}
          t={t}
          currency={currency}
          lang={lang}
        />
        <div className="dashboard-charts">
        <section id="finance" className="chart-grid">
          <ChartPanel
            className="dashboard-chart-finance"
            title={t.financeAndRoi}
            legend={[]}
            headerActions={showPlaceholders ? (
              <>
                <SkeletonBlock className="chart-header-action-skeleton" />
                <SkeletonBlock className="chart-header-action-skeleton" />
              </>
            ) : (
              <>
                {forecast || payback ? (
                  <button type="button" className="ghost-button chart-header-action" onClick={() => setInfoModal("investmentForecast")}>
                    <CalendarClock size={13} />
                    <span>{t.forecast}</span>
                  </button>
                ) : null}
                <button type="button" className="ghost-button chart-header-action" onClick={() => setInfoModal("investmentDetails")}>
                  <List size={13} />
                  <span>{t.detailsAction}</span>
                </button>
              </>
            )}
            infoLabel={t.finance}
            onInfo={() => setInfoModal({ kind: "financeSummary", row: financeSummaryRow ?? rows.at(-1) })}
            infoDisabled={showPlaceholders}
            totalSummaryLoading={showPlaceholders}
            totalSummarySkeletonItemCount={3}
            totalSummarySkeletonColumnCount={2}
            totalSummary={{
              month: t.totals,
              columns: [t.value, t.performance],
              items: [
                {
                  label: t.savings,
                  color: colors.mint,
                  value: formatDisplayMoney(totals.savingsDisplay, currency, lang),
                  cells: [formatDisplayMoney(totals.savingsDisplay, currency, lang), pct(cumulativeRoiPercent)],
                  cellTitles: [undefined, t.monthlyRangeRoiPerformanceTitle],
                  cellClassNames: [undefined, "finance-roi-highlight"],
                },
                {
                  label: t.payment,
                  color: colors.green,
                  value: formatDisplayMoney(totals.paymentsDisplay, currency, lang),
                  cells: [
                    formatDisplayMoney(totals.paymentsDisplay, currency, lang),
                    totals.savingsDisplay
                      ? `${formatNumber((totals.paymentsDisplay / totals.savingsDisplay) * 100, 2, 2)}%`
                      : "",
                  ],
                  cellTitles: [undefined, t.monthlyRangePaymentPerformanceTitle],
                },
                {
                  label: t.consumption,
                  color: colors.ink,
                  value: formatDisplayMoney(totals.savingsDisplay - totals.paymentsDisplay, currency, lang),
                  cells: [
                    formatDisplayMoney(totals.savingsDisplay - totals.paymentsDisplay, currency, lang),
                    totals.savingsDisplay
                      ? `${formatNumber(
                          ((totals.savingsDisplay - totals.paymentsDisplay) / totals.savingsDisplay) * 100,
                          2,
                          2,
                        )}%`
                      : "",
                  ],
                  cellTitles: [undefined, t.monthlyRangeConsumptionPerformanceTitle],
                },
              ],
            }}
          >
            {showPlaceholders ? (
              <ChartSkeleton variant="dual-axis-line" inspectorItemCount={3} inspectorColumnCount={2} inspectorProjectionToggle />
            ) : (
              <FinanceRoiChart
                rows={rows}
                currency={currency}
                forecast={financeForecast}
                investmentByMonth={investmentByMonth}
                onSelectionChange={setFinanceSummaryRow}
                fixedBarDensity
              />
            )}
          </ChartPanel>
          <ChartPanel
            className="dashboard-chart-production"
            title={t.production}
            titleMeta={monthlyProductionCapacity}
            legend={[]}
            infoLabel={t.productionAndExport}
            onInfo={() => setInfoModal("productionExport")}
            infoDisabled={showPlaceholders}
            totalSummaryLoading={showPlaceholders}
            totalSummarySkeletonItemCount={3}
            totalSummarySkeletonColumnCount={1}
            totalSummary={{
              month: t.totals,
              responsiveComparison: true,
              columns: [t.value, t.performance],
              items: [
                ...(projectedProductionTotal !== undefined
                  ? [{
                      label: t.expected,
                      color: colors.blue,
                      value: formatChartEnergy(projectedProductionTotal, "down", lang),
                      cells: [formatChartEnergy(projectedProductionTotal, "down", lang), ""],
                    }]
                  : []),
                {
                  label: t.actual,
                  color: colors.amber,
                  value: formatChartEnergy(totals.production, "down", lang),
                  cells: [
                    <StackedComparisonValue
                      value={formatChartEnergy(totals.production, "down", lang)}
                      comparison={projectedProductionTotal
                        ? `${formatNumber((totals.production / projectedProductionTotal) * 100, 2, 2)}% ${t.ofExpected}`
                        : undefined}
                    />,
                    projectedProductionTotal
                      ? `${formatNumber((totals.production / projectedProductionTotal) * 100, 2, 2)}%`
                      : "",
                  ],
                  cellTitles: [
                    undefined,
                    projectedProductionTotal
                      ? `${formatNumber((totals.production / projectedProductionTotal) * 100, 2, 2)}% ${t.ofExpected}`
                      : undefined,
                  ],
                },
                {
                  label: t.export,
                  color: colors.green,
                  value: formatChartEnergy(totals.exported, "down", lang),
                  cells: [
                    <StackedComparisonValue
                      value={formatChartEnergy(totals.exported, "down", lang)}
                      comparison={totals.production
                        ? `${formatNumber((totals.exported / totals.production) * 100, 2, 2)}% ${t.ofActual}`
                        : undefined}
                    />,
                    totals.production
                      ? `${formatNumber((totals.exported / totals.production) * 100, 2, 2)}%`
                      : "",
                  ],
                  cellTitles: [
                    undefined,
                    totals.production
                      ? `${formatNumber((totals.exported / totals.production) * 100, 2, 2)}% ${t.ofActual}`
                      : undefined,
                  ],
                },
              ],
            }}
          >
            {showPlaceholders ? (
              <ChartSkeleton variant="paired-line" inspectorItemCount={3} inspectorColumnCount={2} inspectorProjectionToggle />
            ) : (
              <ProductionExportChart
                rows={rows}
                projection={productionProjection}
                launchDate={dataState.launchDate}
                capacityKwp={dataState.capacityKwp}
                projectionIssue={dataState.projectionIssue}
                estimateAsOf={monthlyEstimateAsOf}
                fixedBarDensity
                onCapacityChange={setMonthlyProductionCapacity}
              />
            )}
          </ChartPanel>
        </section>

        <section id="energy" className="chart-grid">
          <ChartPanel
            className="dashboard-chart-consumption"
            title={t.consumptionMix}
            legend={[]}
            infoLabel={t.consumptionMix}
            onInfo={() => setInfoModal("totalConsumption")}
            infoDisabled={showPlaceholders}
            totalSummaryLoading={showPlaceholders}
            totalSummarySkeletonItemCount={3}
            totalSummarySkeletonColumnCount={2}
            totalSummary={{
              month: t.totals,
              columns: [t.value, t.solarCoverage],
              items: [
                { label: t.day, color: colors.blue, value: formatConsumptionWithSolar(totals.consumedDay, totals.importedDay, lang), cells: [formatChartEnergy(totals.consumedDay, "up", lang), formatChartEnergy(totals.consumedDay - totals.importedDay, "up", lang)] },
                { label: t.night, color: colors.indigo, value: formatConsumptionWithSolar(totals.consumedNight, totals.importedNight, lang), cells: [formatChartEnergy(totals.consumedNight, "up", lang), formatChartEnergy(totals.consumedNight - totals.importedNight, "up", lang)] },
                { label: t.total, color: colors.ink, value: formatConsumptionWithSolar(totals.consumed, totals.imported, lang), cells: [formatChartEnergy(totals.consumed, "up", lang), formatChartEnergy(totals.consumed - totals.imported, "up", lang)] },
              ],
            }}
          >
            {showPlaceholders ? <ChartSkeleton variant="paired" inspectorItemCount={3} inspectorColumnCount={2} inspectorProjectionToggle /> : <ConsumptionMixChart rows={rows} estimateAsOf={monthlyEstimateAsOf} fixedBarDensity />}
          </ChartPanel>
          <ChartPanel
            className="dashboard-chart-import"
            title={t.import}
            legend={[]}
            totalSummaryLoading={showPlaceholders}
            totalSummarySkeletonItemCount={3}
            totalSummary={{
              month: t.totals,
              columns: [t.value],
              items: [
                { label: t.day, color: colors.blue, value: formatChartEnergy(totals.importedDay, "up", lang), cells: [formatChartEnergy(totals.importedDay, "up", lang)] },
                { label: t.night, color: colors.indigo, value: formatChartEnergy(totals.importedNight, "up", lang), cells: [formatChartEnergy(totals.importedNight, "up", lang)] },
                { label: t.total, color: colors.ink, value: formatChartEnergy(totals.imported, "up", lang), cells: [formatChartEnergy(totals.imported, "up", lang)] },
              ],
            }}
          >
            {showPlaceholders ? <ChartSkeleton variant="stacked" inspectorItemCount={3} inspectorProjectionToggle /> : <ImportMixChart rows={rows} estimateAsOf={monthlyEstimateAsOf} fixedBarDensity />}
          </ChartPanel>
        </section>

        <section className="chart-grid">
          <ChartPanel
            className="dashboard-chart-losses"
            title={t.losses}
            legend={[]}
            infoLabel={t.lossesAbout}
            infoDisabled={showPlaceholders}
            onInfo={() => openChartInfo(t.lossesAbout, <LossesChartInfo lang={lang} />)}
            totalSummaryLoading={showPlaceholders}
            totalSummarySkeletonItemCount={3}
            totalSummary={{
              month: t.totals,
              columns: [t.value],
              items: [
                { label: t.day, color: colors.orange, value: formatChartEnergy(totals.lossesDay, "up", lang), cells: [formatChartEnergy(totals.lossesDay, "up", lang)] },
                { label: t.night, color: colors.rose, value: formatChartEnergy(totals.lossesNight, "up", lang), cells: [formatChartEnergy(totals.lossesNight, "up", lang)] },
                { label: t.total, color: colors.ink, value: formatChartEnergy(totals.lossesDay + totals.lossesNight, "up", lang), cells: [formatChartEnergy(totals.lossesDay + totals.lossesNight, "up", lang)] },
              ],
            }}
          >
            {showPlaceholders ? <ChartSkeleton variant="stacked" inspectorItemCount={3} inspectorProjectionToggle /> : <LossesMixChart rows={rows} estimateAsOf={monthlyEstimateAsOf} fixedBarDensity />}
          </ChartPanel>
          {showPlaceholders ? <GridStatePanelSkeleton /> : (
            <GridStatePanel days={gridDays} bounds={selectedMonthBounds} period="monthly" onInfo={openChartInfo} />
          )}
        </section>
        </div>

        <section id="data" className="data-section">
          <div className="section-heading">
            <div>
              <h2>{formatDataRowCount(rows.length, "monthly", lang)}</h2>
            </div>
            <div className="data-section-actions">
              <div
                className={`what-if-controls${!showPlaceholders && tariffOverrideMonths.size > 0 ? "" : " is-hidden"}`}
                aria-hidden={showPlaceholders || tariffOverrideMonths.size === 0}
              >
                <button
                  type="button"
                  className="ghost-button chart-header-action data-header-action what-if-reset-all"
                  disabled={showPlaceholders || tariffOverrideMonths.size === 0}
                  onClick={() => {
                    setTariffScenarios({});
                    setWhatIfEditorMonth("");
                  }}
                >
                  <RotateCcw size={13} />
                  <span>{t.resetAll}</span>
                </button>
              </div>
              <PeriodCompareButton
                label={t.compare}
                isOpen={isMonthlyCompareOpen}
                onClick={() => setMonthlyCompareOpen(true)}
                disabled={showPlaceholders}
              />
              <RecordsButton lang={lang} onClick={() => setRecordsPeriod("monthly")}
                disabled={showPlaceholders} isOpen={recordsPeriod === "monthly"} />
            </div>
          </div>
          {showPlaceholders ? (
            <DataTableSkeleton period="monthly" currency={currency} />
          ) : (
            <DataTable
              rows={rows}
              period="monthly"
              t={t}
              currency={currency}
              lang={lang}
              onUsdRateInfo={() => setInfoModal("usdRate")}
              onImportPriceInfo={() => setInfoModal("importPrice")}
              onNetPaymentHeaderInfo={() => setInfoModal("netPayment")}
              onRoiInfo={() => setInfoModal("roi")}
              onImportSplitInfo={(row) => setInfoModal({ kind: "importSplit", row })}
              onExportSplitInfo={(row) => setInfoModal({ kind: "exportSplit", row })}
              onConsumedSplitInfo={(row) => setInfoModal({ kind: "consumedSplit", row })}
              onConsumedTotalsInfo={(rows) => setInfoModal({ kind: "consumedTotals", rows })}
              onLossesSplitInfo={(row) => setInfoModal({ kind: "lossesSplit", row })}
              onExportPriceInfo={(row) => setInfoModal({ kind: "exportPrice", row })}
              onRoiValueInfo={(row) => setInfoModal({ kind: "roiCalc", row })}
              onUtilityMeterInfo={(row) => setInfoModal({ kind: "utilityMeter", row })}
              onDocumentsInfo={openDocumentsModal}
              hasDocuments={(row) => Boolean(row.receipt) || payableMonths.has(monthKey(row.date)) || recordedPayments.has(monthKey(row.date))}
              finesByMonth={finesByMonth}
              areFinesLoading={payments.isLoading}
              paidMonths={paidMonths}
              onFinesInfo={(row) => setInfoModal({ kind: "fines", row })}
              onFinesHeaderInfo={() => setInfoModal("finesInfo")}
              scenarioCells={tariffScenarioCells}
              onWhatIfEdit={(row) => setWhatIfEditorMonth(monthKey(row.date))}
            />
          )}
        </section>
          </>
          </PreservedView>
        </div>
        </LanguageContext.Provider>
          );
        })()}
        {recordsPeriod ? (() => {
          const monthly = recordsPeriod === "monthly";
          const hasMonthRange = monthly && range === "range" && rangeFromMonth && rangeToMonth;
          const [fromMonth, toMonth] = selectedMonthBounds;
          const from = hasMonthRange ? new Date(`${fromMonth}-01T00:00:00`) : undefined;
          const toStart = hasMonthRange ? new Date(`${toMonth}-01T00:00:00`) : undefined;
          const to = toStart ? new Date(toStart.getFullYear(), toStart.getMonth() + 1, 0) : undefined;
          const gridBounds: DateBounds = from && to ? [dateKey(from), dateKey(to)]
            : monthly ? dailyDateBounds : selectedDailyBounds;
          return <RecordsModal
            rows={monthly ? dataState.dailyRows : dailyRows}
            options={{ today: new Date(), launchDate: dataState.launchDate, from, to, currency }}
            gridDays={gridDays} gridBounds={gridBounds}
            lang={lang} t={t} onClose={() => setRecordsPeriod(null)}
          />;
        })() : null}
        {infoModalContent && (
          <InfoPopup title={infoModalContent.title} closeLabel={t.close} onClose={() => setInfoModal(null)}>
            {infoModalContent.body}
          </InfoPopup>
        )}
        {documentsModalRow && (
          <DocumentsModal
            row={documentsModalRow}
            document={documentsModalRow.receipt ?? null}
            payments={payments}
            fines={finesByMonth?.get(monthKey(documentsModalRow.date))}
            isPayable={payableMonths.has(monthKey(documentsModalRow.date))}
            t={t}
            lang={lang}
            currency={currency}
            onClose={() => setDocumentsModalRow(null)}
          />
        )}
        {whatIfEditorMonth ? (() => {
          const sourceRow = dataState.rows.find((row) => monthKey(row.date) === whatIfEditorMonth);
          if (!sourceRow) return null;
          return (
            <TariffWhatIfModal
              key={`${whatIfEditorMonth}-${currency}-${sourceRow.usdRate}`}
              row={sourceRow}
              scenario={tariffScenarios[whatIfEditorMonth]}
              t={t}
              lang={lang}
              currency={currency}
              onApply={(scenario) => applyTariffScenario(whatIfEditorMonth, scenario)}
              onReset={() => resetTariffScenario(whatIfEditorMonth)}
              onClose={() => setWhatIfEditorMonth("")}
            />
          );
        })() : null}
        {isMobileSettingsOpen ? (
          <MobileSettingsSheet
            t={t}
            lang={lang}
            setLang={setAppLang}
            currency={currency}
            setCurrency={setAppCurrency}
            onClose={closeMobileSettings}
          />
        ) : null}
        {isPortalPlantSelectorOpen && onPortalPlantSelect && selectedPortalPlantId ? (
          <PortalPlantSelectorDropdown
            plants={portalPlants}
            selectedPlantId={selectedPortalPlantId}
            anchor={portalPlantSelectorButtonRef.current}
            t={t}
            onSelect={onPortalPlantSelect}
            onClose={closePortalPlantSelector}
          />
        ) : null}
        {viewMode !== "market" ? (
          <footer className="dash-footer">
            <span>
              {showPlaceholders ? (
                <SkeletonText width="130px" />
              ) : (
                `${t.updated}${lang === "en" ? " on" : ""} ${footerUpdatedAt ? formatDateTimeLabel(footerUpdatedAt, lang) : "-"}`
              )}
            </span>
          </footer>
        ) : null}
        <MobileBottomNavigation
          t={t}
          viewMode={viewMode}
          isRefreshing={isRefreshing}
          isLoading={showPlaceholders}
          settingsButtonRef={mobileSettingsButtonRef}
          onOverview={() => selectViewModeOrScrollTop(overviewViewMode)}
          onCompare={() => selectViewModeOrScrollTop("comparison")}
          onSettings={() => setMobileSettingsOpen(true)}
          onRefresh={handleRefresh}
          onMarketPrices={() => selectViewModeOrScrollTop("market")}
          onSignOut={onSignOut}
          showPlantSelector={canSelectPortalPlant}
          isPlantSelectorOpen={isPortalPlantSelectorOpen}
          onPlantSelectorOpen={openPortalPlantSelector}
        />
      </section>
    </main>
    </LanguageContext.Provider>
  );
}

function PortalRoot() {
  const initialSession = useMemo(() => storedPortalSession(), []);
  const recoverySession = useMemo(() => recoverySessionFromHash(), []);
  const [authMode, setAuthMode] = useState<AuthMode>(recoverySession ? "reset" : "sign-in");
  const [busy, setBusy] = useState(Boolean(initialSession) && !recoverySession);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [lang, setLang] = useState<Lang>(DEFAULT_LANG);
  const [plants, setPlants] = useState<readonly PortalPlant[]>([]);
  const [selectedPlantId, setSelectedPlantId] = useState("");
  const [dashboardData, setDashboardData] = useState<LoadedData | undefined>();
  const [session, setSession] = useState<PortalSession | undefined>(recoverySession ?? initialSession);
  const [user, setUser] = useState<PortalUser | undefined>();
  const t = portalCopy[lang];
  const apiUrl = API_URL;
  const selectedPlant = plants.find((plant) => plant.id === selectedPlantId);
  const clearToast = () => {
    setError("");
    setInfo("");
  };

  const savePortalSession = (next: PortalSession) => {
    localStorage.setItem(PORTAL_SESSION_KEY, JSON.stringify(next));
    setSession(next);
  };

  const clearPortalSession = () => {
    localStorage.removeItem(PORTAL_SESSION_KEY);
  };

  const loadAuthedState = async (knownUser?: PortalUser, sessionOverride?: PortalSession) => {
    setBusy(true);
    setError("");
    setInfo("");

    try {
      const activeSession = await validPortalSession(sessionOverride ?? session, t, savePortalSession);
      const activeUser = knownUser ?? confirmedPortalSessionUser(activeSession) ?? await getPortalUser(activeSession.access_token);

      if (!isPortalUserConfirmed(activeUser)) {
        setBusy(false);
        setSession(activeSession);
        setUser(activeUser);
        setPlants([]);
        setSelectedPlantId("");
        return;
      }

      const nextPlants = await getPortalPlants(apiUrl, activeSession.access_token, t);
      const nextSelectedPlantId = rememberedPortalPlantId(nextPlants);
      const nextDashboardData = nextSelectedPlantId
        ? await preloadPortalDashboard(apiUrl, nextSelectedPlantId, activeSession.access_token)
        : undefined;

      setBusy(false);
      setSession(activeSession);
      setUser(activeUser);
      setPlants(nextPlants);
      setSelectedPlantId(nextSelectedPlantId);
      setDashboardData(nextDashboardData);
      if (nextSelectedPlantId) rememberPortalPlant(nextSelectedPlantId);
    } catch (loadError) {
      clearPortalSession();
      setBusy(false);
      setError(portalErrorMessage(loadError) || t.sessionExpired);
      setSession(undefined);
      setUser(undefined);
      setPlants([]);
      setSelectedPlantId("");
      setDashboardData(undefined);
    }
  };

  useEffect(() => {
    document.documentElement.lang = lang;
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
  }, [lang]);

  useEffect(() => {
    if (authMode === "reset") return;

    if (!session) {
      setBusy(false);
      return;
    }

    void loadAuthedState();
  }, []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    const registerServiceWorker = () => {
      void navigator.serviceWorker.register("./sw.js").catch(() => undefined);
    };

    if (document.readyState === "complete") {
      registerServiceWorker();
      return;
    }

    window.addEventListener("load", registerServiceWorker, { once: true });
    return () => window.removeEventListener("load", registerServiceWorker);
  }, []);

  const submitAuth = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(authMode === "sign-in" || authMode === "sign-up");
    setError("");
    setInfo("");

    try {
      const data = new FormData(event.currentTarget);
      const email = String(data.get("email") ?? "");
      const password = String(data.get("password") ?? "");
      if (authMode === "recover") {
        await requestPortalPasswordReset(email);
        setBusy(false);
        setInfo(t.resetSent);
        return;
      }

      if (authMode === "reset") {
        if (!session) throw new Error(t.sessionExpired);
        await updatePortalPassword(password, session.access_token);
        setInfo(t.passwordUpdated);
        savePortalSession(session);
        await loadAuthedState(undefined, session);
        return;
      }

      const response = authMode === "sign-up"
        ? await portalSignUp(email, password)
        : await portalSignIn(email, password);

      if (response.access_token && response.refresh_token) {
        const nextSession = portalSessionFromResponse(response, t);
        savePortalSession(nextSession);
        setSession(nextSession);
        if (authMode === "sign-up" && !isPortalUserConfirmed(response.user)) {
          setBusy(false);
          setUser(response.user);
          setPlants([]);
          setSelectedPlantId("");
          setDashboardData(undefined);
          return;
        }
        await loadAuthedState(response.user, nextSession);
        return;
      }

      setBusy(false);
      setInfo(t.waitingCopy);
      setUser(response.user);
    } catch (authError) {
      const message = portalAuthErrorMessage(authError, t);
      if (authMode === "sign-in" && message.toLowerCase().includes("email not confirmed")) {
        setBusy(false);
        setError("");
        setInfo(t.waitingCopy);
        setSession(undefined);
        setUser(undefined);
        setDashboardData(undefined);
        return;
      }

      setBusy(false);
      setError(message);
      setSession(undefined);
      setUser(undefined);
      setDashboardData(undefined);
    }
  };

  const signOut = async () => {
    const activeSession = session;
    clearPortalSession();

    if (activeSession) {
      await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method: "POST",
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${activeSession.access_token}`,
        },
      }).catch(() => undefined);
    }

    setError("");
    setInfo("");
    setAuthMode("sign-in");
    setPlants([]);
    setSelectedPlantId("");
    setDashboardData(undefined);
    setSession(undefined);
    setUser(undefined);
  };

  const selectPortalPlant = async (plantId: string) => {
    if (!session || plantId === selectedPlantId || !plants.some((plant) => plant.id === plantId)) return;

    const previousPlantId = selectedPlantId;
    clearToast();

    try {
      const nextDashboardData = await preloadPortalDashboard(apiUrl, plantId, session.access_token);
      setDashboardData(nextDashboardData);
      setSelectedPlantId(plantId);
      rememberPortalPlant(plantId);
    } catch (selectionError) {
      if (previousPlantId) {
        configureDashboardAccess({
          apiUrl,
          plantId: previousPlantId,
          token: session.access_token,
          tokenKind: "auth",
        });
      }
      setError(portalErrorMessage(selectionError));
      throw selectionError;
    }
  };

  const shell = (content: React.ReactNode) => (
    <div className="portal-shell">
      <PortalToast error={error} info={info} onClose={clearToast} />
      {content}
    </div>
  );

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !apiUrl) {
    return shell(<PortalStatusPanel title={t.configMissing} body="VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_API_PATH" />);
  }

  if (busy) {
    return shell(
      <PortalLoading label={t.loading} lang={lang} setLang={setLang} />,
    );
  }

  if (!session || !user) {
    const isSignUp = authMode === "sign-up";
    const isRecover = authMode === "recover";
    const isReset = authMode === "reset";
    return shell(
      <main className="portal-auth-layout">
        <strong className="portal-auth-brand">{t.brand}</strong>
        <form className="portal-auth-card" onSubmit={submitAuth}>
          <div className="portal-auth-card-head">
            <h2>{isReset || isRecover ? t.resetPassword : isSignUp ? t.signUp : t.signIn}</h2>
            <LanguageSwitcher lang={lang} setLang={setLang} />
          </div>
          {!isReset ? (
            <input name="email" type="email" autoComplete="email" placeholder={t.email} aria-label={t.email} required />
          ) : null}
          {!isRecover ? (
            <input
              name="password"
              type="password"
              autoComplete={isSignUp || isReset ? "new-password" : "current-password"}
              placeholder={isReset ? t.newPassword : t.password}
              aria-label={isReset ? t.newPassword : t.password}
              minLength={6}
              required
            />
          ) : null}
          <button className="primary-button" type="submit">{isRecover ? t.resetPassword : isReset ? t.savePassword : isSignUp ? t.create : t.enter}</button>
          <div className="portal-auth-links">
            <button
              className="link-button"
              type="button"
              onClick={() => {
                setAuthMode(isSignUp || isRecover || isReset ? "sign-in" : "sign-up");
                clearToast();
              }}
            >
              {isSignUp || isRecover || isReset ? t.haveAccount : t.needAccount}
            </button>
            {!isSignUp && !isRecover && !isReset ? (
              <button
                className="link-button"
                type="button"
                onClick={() => {
                  setAuthMode("recover");
                  clearToast();
                }}
              >
                {t.forgotPassword}
              </button>
            ) : null}
          </div>
        </form>
      </main>,
    );
  }

  if (!isPortalUserConfirmed(user)) {
    return shell(
      <PortalStatusPanel title={t.waitingTitle} body={t.waitingCopy} actionLabel={t.retry} onAction={() => void loadAuthedState()} />,
    );
  }

  if (!plants.length) {
    return shell(
      <PortalStatusPanel title={t.noPlantsTitle} body={t.noPlantsCopy} actionLabel={t.retry} onAction={() => void loadAuthedState()} />,
    );
  }

  if (!selectedPlant) return shell(<PortalLoading label={t.loading} lang={lang} setLang={setLang} />);

  return shell(
    <div className="portal-dashboard">
      <App
        key={`${selectedPlant.id}:${session.access_token}`}
        initialLang={lang}
        initialData={dashboardData}
        onLangChange={setLang}
        onSignOut={() => void signOut()}
        portalPlants={plants}
        selectedPortalPlantId={selectedPlant.id}
        onPortalPlantSelect={selectPortalPlant}
      />
    </div>,
  );
}

interface PeriodCompareButtonProps {
  readonly label: string;
  readonly isOpen: boolean;
  readonly onClick: () => void;
  readonly disabled?: boolean;
}

function PeriodCompareButton({ label, isOpen, onClick, disabled = false }: PeriodCompareButtonProps) {
  return (
    <button
      type="button"
      className="ghost-button chart-header-action data-header-action"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={isOpen}
      aria-haspopup="dialog"
    >
      <GitCompareArrows size={13} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

interface DashboardToolbarProps {
  readonly variant?: "desktop" | "mobile";
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly setLang?: (lang: Lang) => void;
  readonly currency: Currency;
  readonly setCurrency?: (currency: Currency) => void;
  readonly viewMode: ViewMode;
  readonly setViewMode?: (viewMode: ViewMode) => void;
  readonly viewOptions: readonly Exclude<ViewMode, "market">[];
  readonly range: RangeKey;
  readonly setRange?: (range: RangeKey) => void;
  readonly monthOptions?: readonly (readonly [string, string])[];
  readonly rangeFromMonth?: string;
  readonly rangeToMonth?: string;
  readonly setRangeFromMonth?: (month: string) => void;
  readonly setRangeToMonth?: (month: string) => void;
  readonly dailyRange?: DailyRangeKey;
  readonly setDailyRange?: (range: DailyRangeKey) => void;
  readonly dailyFromDate?: string;
  readonly dailyToDate?: string;
  readonly setDailyFromDate?: (date: string) => void;
  readonly setDailyToDate?: (date: string) => void;
  readonly dailyDateBounds?: readonly [string, string];
  readonly isRefreshing: boolean;
  readonly refresh?: () => void;
  readonly isLoading: boolean;
  readonly onSignOut?: () => void;
  readonly showSignOut?: boolean;
  readonly showPlantSelector?: boolean;
  readonly isPlantSelectorOpen?: boolean;
  readonly onPlantSelectorOpen?: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

function DashboardToolbar({
  variant = "desktop",
  t,
  lang,
  setLang,
  currency,
  setCurrency,
  viewMode,
  setViewMode,
  viewOptions,
  range,
  setRange,
  monthOptions = [],
  rangeFromMonth = "",
  rangeToMonth = "",
  setRangeFromMonth,
  setRangeToMonth,
  dailyRange = "range",
  setDailyRange,
  dailyFromDate = "",
  dailyToDate = "",
  setDailyFromDate,
  setDailyToDate,
  dailyDateBounds,
  isRefreshing,
  refresh,
  isLoading,
  onSignOut,
  showSignOut = false,
  showPlantSelector = false,
  isPlantSelectorOpen = false,
  onPlantSelectorOpen,
}: DashboardToolbarProps) {
  const [isRangePickerOpen, setRangePickerOpen] = useState(false);
  const [isDailyRangePickerOpen, setDailyRangePickerOpen] = useState(false);
  const rangeToolsRef = useRef<HTMLDivElement | null>(null);
  const dailyRangeToolsRef = useRef<HTMLDivElement | null>(null);
  const applyMonthRangePreset = (count: number) => {
    const latestIndex = monthOptions.length - 1;
    const latestMonth = monthOptions[latestIndex]?.[0];
    const firstMonth = monthOptions[Math.max(0, latestIndex - count + 1)]?.[0];
    if (!latestMonth || !firstMonth) return;

    setRange?.("range");
    setRangeFromMonth?.(firstMonth);
    setRangeToMonth?.(latestMonth);
  };
  const applyDailyRangePreset = (count: number) => {
    const latestDate = dailyDateBounds?.[1];
    const firstDate = dailyDateBounds?.[0];
    if (!latestDate || !firstDate) return;
    const fromDate = shiftDayKey(latestDate, 1 - count);

    setDailyRange?.(`${count}d` as DailyRangeKey);
    setDailyFromDate?.(fromDate < firstDate ? firstDate : fromDate);
    setDailyToDate?.(latestDate);
  };
  const selectedMonthPreset = range === "range"
    ? monthRangePresets.find((count) => {
      const latestIndex = monthOptions.length - 1;
      const latestMonth = monthOptions[latestIndex]?.[0];
      const firstMonth = monthOptions[Math.max(0, latestIndex - count + 1)]?.[0];
      return Boolean(latestMonth && firstMonth && rangeFromMonth === firstMonth && rangeToMonth === latestMonth);
    })
    : undefined;
  const selectedMonthRangeLabel = range === "all"
    ? t.allMonths
    : selectedMonthPreset
      ? lastMonthRangeLabel(selectedMonthPreset, lang)
      : rangeFromMonth && rangeToMonth
        ? formatMonthRangeSelection(rangeFromMonth, rangeToMonth, lang)
        : t.range;
  const selectedDailyRangeLabel = dailyRange === "all"
    ? t.allDays
    : dailyRange.endsWith("d")
      ? lastDayRangeLabel(Number.parseInt(dailyRange, 10), lang)
      : dailyFromDate && dailyToDate
        ? formatDayRangeSelection(dailyFromDate, dailyToDate, lang)
        : t.range;

  useEffect(() => {
    if (!isRangePickerOpen) return undefined;

    const closeOnOutside = (event: PointerEvent) => {
      if (rangeToolsRef.current?.contains(event.target as Node)) return;
      setRangePickerOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setRangePickerOpen(false);
    };

    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isRangePickerOpen]);

  useEffect(() => {
    if (!isDailyRangePickerOpen) return undefined;

    const closeOnOutside = (event: PointerEvent) => {
      if (dailyRangeToolsRef.current?.contains(event.target as Node)) return;
      setDailyRangePickerOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDailyRangePickerOpen(false);
    };

    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isDailyRangePickerOpen]);

  return (
    <header className={`topbar dashboard-toolbar dashboard-toolbar-${variant}`}>
      {variant === "desktop" ? (
        <div className="dashboard-logo" aria-label="Solaroid">
          <img src={`${import.meta.env.BASE_URL}logo-mark.svg`} alt="Solaroid" />
        </div>
      ) : null}
      <div className="toolbar">
        {variant === "desktop" ? (
          <div className="segmented currency" aria-label={t.currency}>
            {(["UAH", "USD"] as Currency[]).map((item) => (
              <button key={item} className={currency === item ? "selected" : ""} onClick={() => setCurrency?.(item)} disabled={isLoading}>
                {item}
              </button>
            ))}
          </div>
        ) : null}
        {variant === "desktop" && setLang ? <LanguageSwitcher lang={lang} setLang={setLang} variant="toolbar" disabled={isLoading} /> : null}
        <div className={`segmented view view-${viewOptions.length}`} aria-label="View">
          {viewOptions.map((item) => (
            <button key={item} className={viewMode === item ? "selected" : ""} onClick={() => setViewMode?.(item)} disabled={isLoading}>
              {item === "monthly" ? t.monthly : item === "daily" ? t.daily : t.comparison}
            </button>
          ))}
        </div>
        {viewMode === "monthly" ? (
          <>
          <div className={`range-tools${variant === "desktop" ? " segmented toolbar-range-control" : ""}`} aria-label="Date range" ref={rangeToolsRef}>
            <button
              type="button"
              className="range-picker-trigger"
              onClick={() => setRangePickerOpen((current) => !current)}
              disabled={isLoading}
              aria-expanded={isRangePickerOpen}
              aria-haspopup="dialog"
              aria-label={`${t.range}: ${selectedMonthRangeLabel}`}
            >
              <CalendarRange className="toolbar-control-icon" size={14} aria-hidden="true" />
              <span>{selectedMonthRangeLabel}</span>
            </button>
            {isRangePickerOpen ? (
              <div className="month-range-controls" role="dialog" aria-label={t.range}>
                <div className="range-preset-row month-range-presets" aria-label="Preset range">
                  <button
                    type="button"
                    className={range === "all" ? "selected" : ""}
                    onClick={() => {
                      setRange?.("all");
                      setRangePickerOpen(false);
                    }}
                    disabled={isLoading}
                  >
                    {t.all}
                  </button>
                  {monthRangePresets.map((count) => (
                    <button
                      key={count}
                      type="button"
                      className={selectedMonthPreset === count ? "selected" : ""}
                      onClick={() => {
                        applyMonthRangePreset(count);
                        setRangePickerOpen(false);
                      }}
                      disabled={isLoading || !monthOptions.length}
                    >
                      {monthRangeLabel(count, lang)}
                    </button>
                  ))}
                </div>
                <label className="month-field">
                  <span>{t.from}</span>
                  <input
                    type="month"
                    value={rangeFromMonth}
                    onChange={(event) => {
                      setRange?.("range");
                      setRangeFromMonth?.(event.target.value);
                    }}
                    min={monthOptions[0]?.[0]}
                    max={monthOptions.at(-1)?.[0]}
                    disabled={isLoading}
                  />
                </label>
                <label className="month-field">
                  <span>{t.to}</span>
                  <input
                    type="month"
                    value={rangeToMonth}
                    onChange={(event) => {
                      setRange?.("range");
                      setRangeToMonth?.(event.target.value);
                    }}
                    min={monthOptions[0]?.[0]}
                    max={monthOptions.at(-1)?.[0]}
                    disabled={isLoading}
                  />
                </label>
              </div>
            ) : null}
          </div>
          </>
        ) : viewMode === "daily" ? (
          <>
            <div className={`daily-range-tools${variant === "desktop" ? " segmented toolbar-range-control" : ""}`} aria-label={t.range} ref={dailyRangeToolsRef}>
              <button
                type="button"
                className="range-picker-trigger"
                onClick={() => setDailyRangePickerOpen((current) => !current)}
                disabled={isLoading}
                aria-expanded={isDailyRangePickerOpen}
                aria-haspopup="dialog"
                aria-label={`${t.range}: ${selectedDailyRangeLabel}`}
              >
                <CalendarRange className="toolbar-control-icon" size={14} aria-hidden="true" />
                <span>{selectedDailyRangeLabel}</span>
              </button>
              {isDailyRangePickerOpen ? (
                <div className="daily-date-range-controls" role="dialog" aria-label={t.range}>
                  <div className="range-preset-row daily-range-presets" aria-label="Preset range">
                    <button
                      type="button"
                      className={dailyRange === "all" ? "selected" : ""}
                      onClick={() => {
                        setDailyRange?.("all");
                        setDailyRangePickerOpen(false);
                      }}
                      disabled={isLoading}
                    >
                      {t.all}
                    </button>
                    {dailyRangePresets.map((count) => {
                      const item = `${count}d` as DailyRangeKey;
                      return (
                        <button
                          key={item}
                          type="button"
                          className={dailyRange === item ? "selected" : ""}
                          onClick={() => {
                            applyDailyRangePreset(count);
                            setDailyRangePickerOpen(false);
                          }}
                          disabled={isLoading || !dailyDateBounds?.[1]}
                        >
                          {dayRangeLabel(count, lang)}
                        </button>
                      );
                    })}
                  </div>
                  <label className="month-field">
                    <span>{t.from}</span>
                    <input
                      type="date"
                      value={dailyFromDate}
                      onChange={(event) => {
                        setDailyRange?.("range");
                        setDailyFromDate?.(event.target.value);
                      }}
                      min={dailyDateBounds?.[0]}
                      max={dailyDateBounds?.[1]}
                      disabled={isLoading}
                    />
                  </label>
                  <label className="month-field">
                    <span>{t.to}</span>
                    <input
                      type="date"
                      value={dailyToDate}
                      onChange={(event) => {
                        setDailyRange?.("range");
                        setDailyToDate?.(event.target.value);
                      }}
                      min={dailyDateBounds?.[0]}
                      max={dailyDateBounds?.[1]}
                      disabled={isLoading}
                    />
                  </label>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
        {variant === "desktop" ? (
          <div className="segmented toolbar-refresh-control">
            <button
              type="button"
              className={`refresh-button${isRefreshing ? " is-refreshing" : ""}`}
              onClick={refresh}
              disabled={isRefreshing}
              aria-label={t.refresh}
              title={t.refresh}
            >
              <RefreshCw size={18} />
            </button>
            <MarketPricesButton label={t.marketPrices} active={viewMode === "market"} size={18}
              onSelect={isLoading ? undefined : () => setViewMode?.("market")} />
            {showPlantSelector ? (
              <button
                type="button"
                className="portal-plant-selector-button"
                onClick={onPlantSelectorOpen}
                disabled={isLoading || !onPlantSelectorOpen}
                aria-label={t.switchPlant}
                aria-expanded={isPlantSelectorOpen}
                aria-haspopup="listbox"
                title={t.switchPlant}
              >
                <PanelsTopLeft size={18} />
              </button>
            ) : null}
            {onSignOut || showSignOut ? (
              <button
                type="button"
                className="portal-logout-button"
                onClick={onSignOut}
                disabled={isLoading || !onSignOut}
                aria-label={t.signOut}
                title={t.signOut}
              >
                <LogOut size={18} />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </header>
  );
}

function MarketPricesButton({ label, active, onSelect, size }: {
  readonly label: string;
  readonly active: boolean;
  readonly onSelect?: () => void;
  readonly size: number;
}) {
  return (
    <button type="button" className={active ? "selected is-active" : ""} onClick={onSelect} disabled={!onSelect}
      aria-label={label} aria-current={active ? "page" : undefined} title={label}>
      <ChartNoAxesCombined size={size} aria-hidden="true" />
    </button>
  );
}

interface MobileBottomNavigationProps {
  readonly t: Record<string, string>;
  readonly viewMode: ViewMode;
  readonly isRefreshing: boolean;
  readonly isLoading: boolean;
  readonly settingsButtonRef: React.RefObject<HTMLButtonElement | null>;
  readonly onOverview: () => void;
  readonly onCompare: () => void;
  readonly onSettings: () => void;
  readonly onRefresh: () => void;
  readonly onMarketPrices?: () => void;
  readonly onSignOut?: () => void;
  readonly showSignOut?: boolean;
  readonly showPlantSelector?: boolean;
  readonly isPlantSelectorOpen?: boolean;
  readonly onPlantSelectorOpen?: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

function MobileBottomNavigation({
  t,
  viewMode,
  isRefreshing,
  isLoading,
  settingsButtonRef,
  onOverview,
  onCompare,
  onSettings,
  onRefresh,
  onMarketPrices,
  onSignOut,
  showSignOut = false,
  showPlantSelector = false,
  isPlantSelectorOpen = false,
  onPlantSelectorOpen,
}: MobileBottomNavigationProps) {
  const isOverview = viewMode === "monthly" || viewMode === "daily";

  return (
    <nav className="mobile-bottom-nav" aria-label="Navigation">
      {onSignOut || showSignOut ? (
        <button type="button" onClick={onSignOut} disabled={isLoading || !onSignOut} aria-label={t.signOut} title={t.signOut}>
          <LogOut size={21} />
        </button>
      ) : null}
      {showPlantSelector ? (
        <button
          type="button"
          onClick={onPlantSelectorOpen}
          disabled={isLoading || !onPlantSelectorOpen}
          aria-label={t.switchPlant}
          aria-expanded={isPlantSelectorOpen}
          aria-haspopup="listbox"
          title={t.switchPlant}
        >
          <PanelsTopLeft size={21} />
        </button>
      ) : null}
      <button
        type="button"
        className={isRefreshing ? "is-refreshing" : ""}
        onClick={onRefresh}
        disabled={isLoading || isRefreshing}
        aria-label={t.refresh}
        title={t.refresh}
      >
        <RefreshCw size={21} />
      </button>
      <MarketPricesButton label={t.marketPrices} active={viewMode === "market"} onSelect={isLoading ? undefined : onMarketPrices} size={21} />
      <button
        type="button"
        className={isOverview ? "is-active" : ""}
        onClick={onOverview}
        disabled={isLoading}
        aria-current={isOverview ? "page" : undefined}
        aria-label={t.overview}
        title={t.overview}
      >
        <LayoutDashboard size={21} />
      </button>
      <button
        type="button"
        className={viewMode === "comparison" ? "is-active" : ""}
        onClick={onCompare}
        disabled={isLoading}
        aria-current={viewMode === "comparison" ? "page" : undefined}
        aria-label={t.comparison}
        title={t.comparison}
      >
        <GitCompareArrows size={21} />
      </button>
      <button
        ref={settingsButtonRef}
        type="button"
        onClick={onSettings}
        disabled={isLoading}
        aria-label={t.settings}
        aria-haspopup="dialog"
        title={t.settings}
      >
        <Settings2 size={21} />
      </button>
    </nav>
  );
}

interface MobileSettingsSheetProps {
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly setLang: (lang: Lang) => void;
  readonly currency: Currency;
  readonly setCurrency: (currency: Currency) => void;
  readonly onClose: () => void;
}

function MobileSettingsSheet({
  t,
  lang,
  setLang,
  currency,
  setCurrency,
  onClose,
}: MobileSettingsSheetProps) {
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeButtonRef.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div className="modal-backdrop mobile-settings-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="mobile-settings-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mobile-settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mobile-settings-heading">
          <h2 id="mobile-settings-title">{t.settings}</h2>
          <button ref={closeButtonRef} type="button" className="icon-button" onClick={onClose} aria-label={t.close}>
            <X size={18} />
          </button>
        </div>
        <div className="mobile-settings-field">
          <span>{t.currency}</span>
          <div className="segmented mobile-settings-options" aria-label={t.currency}>
            {(["UAH", "USD"] as Currency[]).map((item) => (
              <button key={item} type="button" className={currency === item ? "selected" : ""} onClick={() => setCurrency(item)}>
                {item}
              </button>
            ))}
          </div>
        </div>
        <div className="mobile-settings-field">
          <span>{t.language}</span>
          <div className="segmented mobile-settings-options" aria-label={t.language}>
            {(["en", "uk"] as Lang[]).map((item) => (
              <button key={item} type="button" className={lang === item ? "selected" : ""} onClick={() => setLang(item)}>
                {item.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

interface PortalPlantSelectorDropdownProps {
  readonly plants: readonly PortalPlant[];
  readonly selectedPlantId: string;
  readonly anchor: HTMLButtonElement | null;
  readonly t: Record<string, string>;
  readonly onSelect: (plantId: string) => Promise<void>;
  readonly onClose: () => void;
}

interface PortalPlantSelectorPosition {
  readonly top?: number;
  readonly bottom?: number;
  readonly left: number;
  readonly width: number;
}

function PortalPlantSelectorDropdown({
  plants,
  selectedPlantId,
  anchor,
  t,
  onSelect,
  onClose,
}: PortalPlantSelectorDropdownProps) {
  const [pendingPlantId, setPendingPlantId] = useState("");
  const [query, setQuery] = useState("");
  const [activePlantId, setActivePlantId] = useState(selectedPlantId);
  const [position, setPosition] = useState<PortalPlantSelectorPosition>();
  const searchRef = useRef<HTMLInputElement | null>(null);
  const didFocusSearchRef = useRef(false);
  const filteredPlants = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    if (!normalizedQuery) return plants;
    return plants.filter((plant) => plant.id.toLocaleLowerCase().includes(normalizedQuery));
  }, [plants, query]);

  React.useLayoutEffect(() => {
    if (!anchor) return undefined;

    const updatePosition = () => {
      const rect = anchor.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = window.innerHeight;
      const container = anchor.closest<HTMLElement>(".content");
      const containerRect = container?.getBoundingClientRect();
      const containerStyle = container ? window.getComputedStyle(container) : undefined;
      const containerPaddingLeft = Number.parseFloat(containerStyle?.paddingLeft ?? "0") || 0;
      const containerPaddingRight = Number.parseFloat(containerStyle?.paddingRight ?? "0") || 0;
      const boundaryLeft = Math.max(8, (containerRect?.left ?? 8) + containerPaddingLeft);
      const boundaryRight = Math.min(
        viewportWidth - 8,
        (containerRect?.right ?? viewportWidth - 8) - containerPaddingRight,
      );
      const width = Math.min(320, boundaryRight - boundaryLeft);
      const centeredLeft = rect.left + rect.width / 2 - width / 2;
      const left = Math.min(Math.max(boundaryLeft, centeredLeft), boundaryRight - width);
      const spaceBelow = viewportHeight - rect.bottom;
      const openAbove = spaceBelow < 260 && rect.top > spaceBelow;

      setPosition(openAbove
        ? { bottom: viewportHeight - rect.top + 8, left, width }
        : { top: rect.bottom + 8, left, width });
    };

    updatePosition();
    const observer = new ResizeObserver(updatePosition);
    observer.observe(anchor);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [anchor]);

  React.useLayoutEffect(() => {
    if (!position || didFocusSearchRef.current) return;
    didFocusSearchRef.current = true;
    searchRef.current?.focus({ preventScroll: true });
  }, [position]);

  useEffect(() => {
    if (filteredPlants.some((plant) => plant.id === activePlantId)) return;
    setActivePlantId(filteredPlants[0]?.id ?? "");
  }, [activePlantId, filteredPlants]);

  useEffect(() => {
    if (!activePlantId) return;
    document.getElementById(`portal-plant-option-${activePlantId}`)?.scrollIntoView({ block: "nearest" });
  }, [activePlantId]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pendingPlantId) onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose, pendingPlantId]);

  const selectPlant = async (plantId: string) => {
    if (plantId === selectedPlantId) {
      onClose();
      return;
    }

    setPendingPlantId(plantId);
    try {
      await onSelect(plantId);
      onClose();
    } catch {
      setPendingPlantId("");
    }
  };

  const focusPlantOption = (plantId: string) => {
    setActivePlantId(plantId);
    window.requestAnimationFrame(() => document.getElementById(`portal-plant-option-${plantId}`)?.focus());
  };

  const moveActivePlant = (position: "first" | "last" | "next" | "previous", currentPlantId = activePlantId) => {
    if (!filteredPlants.length) return;
    if (position === "first" || position === "last") {
      focusPlantOption(filteredPlants[position === "first" ? 0 : filteredPlants.length - 1].id);
      return;
    }

    const activeIndex = filteredPlants.findIndex((plant) => plant.id === currentPlantId);
    const offset = position === "next" ? 1 : -1;
    const nextIndex = activeIndex < 0
      ? position === "next" ? 0 : filteredPlants.length - 1
      : (activeIndex + offset + filteredPlants.length) % filteredPlants.length;
    focusPlantOption(filteredPlants[nextIndex].id);
  };

  const handleKeyboardControl = (event: React.KeyboardEvent<HTMLElement>) => {
    if (pendingPlantId) return;
    const target = event.target as HTMLElement;
    const focusedPlantId = target.dataset.plantId;
    const isSearchFocused = event.target === searchRef.current;
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      if (event.key === "Home" || event.key === "End") {
        moveActivePlant(event.key === "Home" ? "first" : "last");
      } else if (isSearchFocused) {
        moveActivePlant(event.key === "ArrowDown" ? "first" : "last");
      } else {
        moveActivePlant(event.key === "ArrowDown" ? "next" : "previous", focusedPlantId);
      }
      return;
    }
    if (event.key === "Enter" && activePlantId && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void selectPlant(activePlantId);
    }
  };

  if (!anchor) return null;

  return createPortal(
    <div className="portal-plant-selector-backdrop" role="presentation" onMouseDown={() => {
      if (!pendingPlantId) onClose();
    }}>
      <section
        className="portal-plant-selector-dropdown"
        role="dialog"
        aria-modal="true"
        aria-label={t.switchPlant}
        style={position ?? { left: 8, width: 320, visibility: "hidden" }}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={handleKeyboardControl}
      >
        <div className="portal-plant-selector-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t.searchPlants}
            aria-label={t.searchPlants}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="portal-plant-selector-list"
            aria-activedescendant={activePlantId ? `portal-plant-option-${activePlantId}` : undefined}
            disabled={Boolean(pendingPlantId)}
          />
        </div>
        <div id="portal-plant-selector-list" className="portal-plant-selector-list" role="listbox" aria-label={t.switchPlant}>
          {filteredPlants.map((plant, index) => {
            const isSelected = plant.id === selectedPlantId;
            const isPending = plant.id === pendingPlantId;
            const isActive = plant.id === activePlantId;
            return (
              <button
                key={plant.id}
                id={`portal-plant-option-${plant.id}`}
                type="button"
                className={`${isSelected ? "is-selected" : ""}${isActive ? " is-active" : ""}`.trim()}
                role="option"
                aria-selected={isSelected}
                data-plant-id={plant.id}
                tabIndex={index === 0 ? 0 : -1}
                disabled={Boolean(pendingPlantId)}
                onFocus={() => setActivePlantId(plant.id)}
                onMouseMove={() => setActivePlantId(plant.id)}
                onClick={() => void selectPlant(plant.id)}
              >
                <span>{plant.id}</span>
                {isPending ? <RefreshCw className="is-spinning" size={17} aria-hidden="true" /> : isSelected ? <CheckCircle2 size={17} aria-hidden="true" /> : null}
              </button>
            );
          })}
          {!filteredPlants.length ? <p>{t.noPlantsFound}</p> : null}
        </div>
      </section>
    </div>,
    document.body,
  );
}

interface PortalLoadingProps {
  readonly label: string;
  readonly lang: Lang;
  readonly setLang: (lang: Lang) => void;
}

function PortalLoading({ label, lang, setLang }: PortalLoadingProps) {
  const t = i18n[lang];
  const mobileSettingsButtonRef = useRef<HTMLButtonElement | null>(null);
  const disabledAction = () => undefined;
  return (
    <main className="app-shell portal-dashboard portal-loading-app" aria-label={label} aria-busy="true">
      <section className="content">
        <DashboardToolbar
          variant="desktop"
          t={t}
          lang={lang}
          setLang={setLang}
          currency="UAH"
          viewMode="monthly"
          viewOptions={["monthly", "daily", "comparison"]}
          range="all"
          isRefreshing
          isLoading
          showSignOut
          showPlantSelector
        />
        <DashboardToolbar
          variant="mobile"
          t={t}
          lang={lang}
          currency="UAH"
          viewMode="monthly"
          viewOptions={["monthly", "daily"]}
          range="all"
          isRefreshing
          isLoading
          showSignOut
        />
        <LanguageContext.Provider value={lang}><MonthlyPageSkeletonTail /></LanguageContext.Provider>
        <MobileBottomNavigation
          t={t}
          viewMode="monthly"
          isRefreshing
          isLoading
          settingsButtonRef={mobileSettingsButtonRef}
          onOverview={disabledAction}
          onCompare={disabledAction}
          onSettings={disabledAction}
          onRefresh={disabledAction}
          showSignOut
          showPlantSelector
        />
      </section>
    </main>
  );
}

function MonthlyPageSkeletonTail() {
  return (
    <>
      <div className="dashboard-charts">
      <section id="finance" className="chart-grid">
        <ChartPanelSkeleton className="dashboard-chart-finance" chartSkeletonVariant="dual-axis-line" hasLegend={false} hasHeaderInfo headerActionCount={2} hasTotalSummary inspectorItemCount={3} inspectorColumnCount={2} inspectorProjectionToggle totalSummaryItemCount={3} totalSummaryColumnCount={2} />
        <ChartPanelSkeleton className="dashboard-chart-production" chartSkeletonVariant="paired-line" hasLegend={false} hasHeaderInfo hasTotalSummary inspectorItemCount={3} inspectorColumnCount={2} inspectorProjectionToggle totalSummaryItemCount={3} totalSummaryColumnCount={1} />
      </section>
      <section id="energy" className="chart-grid">
        <ChartPanelSkeleton className="dashboard-chart-consumption" chartSkeletonVariant="paired" hasLegend={false} hasHeaderInfo hasTotalSummary inspectorItemCount={3} inspectorColumnCount={2} inspectorProjectionToggle totalSummaryItemCount={3} totalSummaryColumnCount={2} />
        <ChartPanelSkeleton className="dashboard-chart-import" chartSkeletonVariant="stacked" hasLegend={false} hasHeaderInfo hasTotalSummary inspectorItemCount={3} inspectorProjectionToggle totalSummaryItemCount={3} />
      </section>
      <section className="chart-grid">
        <ChartPanelSkeleton className="dashboard-chart-losses" chartSkeletonVariant="stacked" hasLegend={false} hasHeaderInfo hasTotalSummary inspectorItemCount={3} inspectorProjectionToggle totalSummaryItemCount={3} />
        <GridStatePanelSkeleton />
      </section>
      </div>
      <section id="data" className="data-section">
        <div className="section-heading">
          <div>
            <SkeletonText width="96px" height="18px" />
          </div>
          <PeriodActionsSkeleton />
        </div>
        <DataTableSkeleton period="monthly" currency="UAH" />
      </section>
    </>
  );
}

function DailyPageSkeleton({ currency }: { readonly currency: Currency }) {
  return (
    <>
      <div className="dashboard-charts">
      <section id="energy" className="chart-grid">
        <ChartPanelSkeleton className="dashboard-chart-finance" chartSkeletonVariant="dual-axis-line" hasLegend={false} hasTotalSummary inspectorItemCount={3} inspectorColumnCount={2} totalSummaryItemCount={3} totalSummaryColumnCount={2} />
        <ChartPanelSkeleton className="dashboard-chart-production" chartSkeletonVariant="paired-line" hasLegend={false} hasTotalSummary inspectorItemCount={3} inspectorColumnCount={1} totalSummaryItemCount={3} totalSummaryColumnCount={1} />
      </section>
      <section id="finance" className="chart-grid">
        <ChartPanelSkeleton className="dashboard-chart-consumption" chartSkeletonVariant="paired" hasLegend={false} hasTotalSummary inspectorItemCount={3} inspectorColumnCount={2} totalSummaryItemCount={3} totalSummaryColumnCount={2} />
        <ChartPanelSkeleton className="dashboard-chart-import" chartSkeletonVariant="stacked" hasLegend={false} hasTotalSummary inspectorItemCount={3} totalSummaryItemCount={3} />
        <ChartPanelSkeleton className="dashboard-chart-losses" chartSkeletonVariant="stacked" hasLegend={false} hasHeaderInfo hasTotalSummary inspectorItemCount={3} totalSummaryItemCount={3} />
        <GridStatePanelSkeleton />
      </section>
      </div>
      <section id="data" className="data-section">
        <div className="section-heading">
          <div>
            <SkeletonText width="96px" height="18px" />
          </div>
          <PeriodActionsSkeleton />
        </div>
        <DataTableSkeleton period="daily" currency={currency} />
      </section>
    </>
  );
}

function GridStatePanelSkeleton() {
  return <ChartPanelSkeleton className="dashboard-chart-grid" chartSkeletonVariant="stacked" hasLegend={false} hasHeaderInfo hasTotalSummary inspectorItemCount={3} inspectorColumnCount={2} totalSummaryItemCount={3} totalSummaryColumnCount={2} />;
}

function PeriodActionsSkeleton() {
  const lang = useLanguage();
  return <div className="data-section-actions">
    <PeriodCompareButton label={i18n[lang].compare} isOpen={false} onClick={() => {}} disabled />
    <RecordsButton lang={lang} isOpen={false} onClick={() => {}} disabled />
  </div>;
}

function PlantComparisonPageSkeleton() {
  return (
    <div className="plant-comparison-view">
    <section className="plant-comparison-section" aria-busy="true">
      <div className="section-heading">
        <div>
          <SkeletonText width="168px" height="22px" />
          <SkeletonText width="min(440px, 100%)" height="16px" />
        </div>
        <SkeletonText width="190px" height="42px" />
      </div>
      <div className="plant-comparison-controls">
        <SkeletonText width="100%" height="62px" />
        <SkeletonText width="100%" height="62px" />
        <SkeletonText width="116px" height="42px" />
      </div>
    </section>
    </div>
  );
}

interface ChartPanelSkeletonProps {
  readonly className?: string;
  readonly chartSkeletonVariant?: ChartSkeletonVariant;
  readonly hasLegend?: boolean;
  readonly hasSummary?: boolean;
  readonly hasInfo?: boolean;
  readonly hasHeaderInfo?: boolean;
  readonly headerActionCount?: number;
  readonly hasTotalSummary?: boolean;
  readonly legendValueCount?: number;
  readonly inspectorItemCount?: number;
  readonly inspectorColumnCount?: number;
  readonly inspectorProjectionToggle?: boolean;
  readonly totalSummaryItemCount?: number;
  readonly totalSummaryColumnCount?: number;
}

function ChartPanelSkeleton({
  className,
  chartSkeletonVariant = "paired",
  hasLegend = true,
  hasSummary = false,
  hasInfo = false,
  hasHeaderInfo = false,
  headerActionCount = 0,
  hasTotalSummary = false,
  legendValueCount = 0,
  inspectorItemCount = 2,
  inspectorColumnCount = 1,
  inspectorProjectionToggle = false,
  totalSummaryItemCount = 2,
  totalSummaryColumnCount = 1,
}: ChartPanelSkeletonProps) {
  return (
    <article className={`chart-panel${className ? ` ${className}` : ""}`} aria-busy="true">
      <div className={`chart-head${hasSummary ? " chart-head-with-summary" : ""}${hasLegend ? "" : " chart-head-without-legend"}`}>
        <div className="chart-title">
          <h2><SkeletonText width="128px" height="18px" /></h2>
          {hasHeaderInfo || headerActionCount ? (
            <div className="chart-title-actions">
              {Array.from({ length: headerActionCount }).map((_, index) => (
                <SkeletonBlock className="chart-header-action-skeleton" key={index} />
              ))}
              {hasHeaderInfo ? <DisabledInfoIcon className="chart-summary-info-button chart-panel-info-button" size={14} /> : null}
            </div>
          ) : null}
        </div>
        {hasSummary ? (
          <dl className="chart-summary chart-summary-skeleton">
            {[0, 1].map((index) => (
              <div key={index}>
                <dt><SkeletonText width={index === 0 ? "76px" : "58px"} height="16px" /></dt>
                <dd>
                  <SkeletonText width={index === 0 ? "104px" : "138px"} height="16px" />
                  {index === 0 && hasInfo ? <DisabledInfoIcon className="chart-summary-info-button" size={14} /> : null}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {hasLegend ? (
          <div className={`legend${legendValueCount ? " legend-with-values" : ""}`}>
            {Array.from({ length: legendValueCount || 2 }).map((_, index) => (
              <span className="legend-item" key={index}>
                <SkeletonText width={index === 0 ? "72px" : "58px"} height="14px" />
                {legendValueCount ? <SkeletonText width={index === 1 ? "96px" : "78px"} height="16px" /> : null}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <ChartSkeleton variant={chartSkeletonVariant} inspectorItemCount={inspectorItemCount} inspectorColumnCount={inspectorColumnCount} inspectorProjectionToggle={inspectorProjectionToggle} />
      {hasTotalSummary ? (
        <ChartInspectorSkeleton itemCount={totalSummaryItemCount} columnCount={totalSummaryColumnCount} />
      ) : null}
    </article>
  );
}

function ChartInspectorSkeleton({
  hasInfo = false,
  itemCount = 2,
  columnCount = 1,
  projectionToggle = false,
}: {
  readonly hasInfo?: boolean;
  readonly itemCount?: number;
  readonly columnCount?: number;
  readonly projectionToggle?: boolean;
}) {
  return (
    <div className={`chart-inspector chart-inspector-skeleton${hasInfo ? " has-delta-info" : ""}${projectionToggle ? " has-projection-switch" : ""}`} aria-busy="true">
      <table className={`chart-inspector-table${columnCount === 1 ? " is-two-column" : ""}`}>
        {columnCount === 1 ? (
          <colgroup>
            <col className="chart-inspector-label-column" />
            <col className="chart-inspector-value-column" />
          </colgroup>
        ) : null}
        <thead>
          <tr>
            <th>
              <span className="chart-inspector-period">
                <SkeletonText width="58px" height="14px" />
              </span>
              {hasInfo ? <DisabledInfoIcon className="chart-inspector-info" size={12} /> : null}
            </th>
            {Array.from({ length: columnCount }).map((_, index) => (
              <th key={index}><SkeletonText width={projectionToggle && index === 0 ? "72px" : "46px"} height="12px" /></th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: itemCount }).map((_, index) => (
            <tr key={index}>
              <th scope="row">
                <span className="chart-inspector-label">
                  <SkeletonBlock className="chart-inspector-dot-skeleton" />
                  <SkeletonText width={index === 1 ? "64px" : "78px"} height="14px" />
                </span>
              </th>
              {Array.from({ length: columnCount }).map((_, cellIndex) => (
                <td key={cellIndex}><SkeletonText width={cellIndex === 0 ? "88px" : "54px"} height="14px" /></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PortalStatusPanel({
  title,
  body,
  actionLabel,
  message,
  onAction,
}: {
  readonly title: string;
  readonly body: string;
  readonly actionLabel?: string;
  readonly message?: React.ReactNode;
  readonly onAction?: () => void;
}) {
  return (
    <main className="portal-center-panel">
      <h1>{title}</h1>
      <p>{body}</p>
      {message}
      {actionLabel && onAction ? <button className="primary-button" type="button" onClick={onAction}>{actionLabel}</button> : null}
    </main>
  );
}

function PortalToast({ error, info, onClose }: { readonly error: string; readonly info: string; readonly onClose: () => void }) {
  if (!error && !info) return null;

  const isError = Boolean(error);
  return (
    <div className="portal-toast-region" aria-live={isError ? "assertive" : "polite"}>
      <section className={isError ? "portal-toast error" : "portal-toast"} role={isError ? "alert" : "status"}>
        {isError ? <CircleAlert size={18} /> : <CheckCircle2 size={18} />}
        <p>{error || info}</p>
        <button type="button" onClick={onClose} aria-label="Dismiss">
          <X size={16} />
        </button>
      </section>
    </div>
  );
}

async function portalSignUp(email: string, password: string) {
  return portalAuthRequest<PortalAuthResponse>("/auth/v1/signup", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

async function portalSignIn(email: string, password: string) {
  return portalAuthRequest<PortalAuthResponse>("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

async function requestPortalPasswordReset(email: string) {
  const redirectTo = typeof window === "undefined" ? "" : `${window.location.origin}${window.location.pathname}`;
  const path = redirectTo ? `/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}` : "/auth/v1/recover";

  return portalAuthRequest<PortalAuthResponse>(path, {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

async function updatePortalPassword(password: string, accessToken: string) {
  return portalAuthRequest<PortalAuthResponse>("/auth/v1/user", {
    method: "PUT",
    token: accessToken,
    body: JSON.stringify({ password }),
  });
}

async function refreshPortalSession(refreshToken: string) {
  return portalAuthRequest<PortalAuthResponse>("/auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
}

async function getPortalUser(accessToken: string) {
  const response = await portalAuthRequest<PortalUser | { readonly user: PortalUser }>("/auth/v1/user", {
    method: "GET",
    token: accessToken,
  });

  return "user" in response ? response.user : response;
}

async function getPortalPlants(apiUrl: string, accessToken: string, t: PortalCopy) {
  if (!accessToken) throw new Error(t.sessionExpired);

  const url = new URL(apiUrl);
  url.searchParams.set("plants", "1");

  const response = await fetch(url, {
    headers: {
      authorization: `Bearer ${accessToken}`,
    },
  });

  if (!response.ok) throw new Error(await response.text());

  const data = await response.json() as PortalAccessResponse;
  return data.plants ?? [];
}

async function preloadPortalDashboard(apiUrl: string, plantId: string, token: string) {
  configureDashboardAccess({
    apiUrl,
    plantId,
    token,
    tokenKind: "auth",
  });

  return loadDashboardData();
}

async function portalAuthRequest<T>(
  path: string,
  options: { readonly method: string; readonly body?: string; readonly token?: string },
): Promise<T> {
  const response = await fetch(`${SUPABASE_URL}${path}`, {
    method: options.method,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${options.token ?? SUPABASE_ANON_KEY}`,
      "Content-Type": "application/json",
    },
    body: options.body,
  });

  const data = await response.json() as PortalAuthResponse;
  if (!response.ok) throw new Error(data.error_description ?? data.msg ?? data.error ?? "Request failed");

  return data as T;
}

async function validPortalSession(
  session: PortalSession | undefined,
  t: PortalCopy,
  saveSession: (session: PortalSession) => void,
) {
  const activeSession = session ?? storedPortalSession();

  if (!activeSession) throw new Error(t.sessionExpired);

  const now = Math.floor(Date.now() / 1000);
  if (activeSession.expires_at && activeSession.expires_at - now > TOKEN_REFRESH_WINDOW_SECONDS) {
    return activeSession;
  }

  const refreshed = await refreshPortalSession(activeSession.refresh_token);
  const next = portalSessionFromResponse(refreshed, t);
  saveSession(next);
  return next;
}

function portalSessionFromResponse(response: PortalAuthResponse, t: PortalCopy): PortalSession {
  if (!response.access_token || !response.refresh_token) {
    throw new Error(t.sessionExpired);
  }

  return {
    access_token: response.access_token,
    refresh_token: response.refresh_token,
    expires_at: response.expires_in
      ? Math.floor(Date.now() / 1000) + response.expires_in
      : undefined,
    user: response.user,
  };
}

function confirmedPortalSessionUser(session: PortalSession) {
  return session.user && isPortalUserConfirmed(session.user) ? session.user : undefined;
}

function storedPortalSession(): PortalSession | undefined {
  const raw = localStorage.getItem(PORTAL_SESSION_KEY);
  if (!raw) return undefined;

  try {
    const session = JSON.parse(raw) as PortalSession;
    return session.access_token && session.refresh_token ? session : undefined;
  } catch {
    return undefined;
  }
}

function recoverySessionFromHash(): PortalSession | undefined {
  if (typeof window === "undefined") return undefined;

  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  if (params.get("type") !== "recovery") return undefined;

  const accessToken = params.get("access_token") ?? "";
  const refreshToken = params.get("refresh_token") ?? "";
  const expiresIn = Number(params.get("expires_in") ?? 0);
  if (!accessToken || !refreshToken) return undefined;

  window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_at: Number.isFinite(expiresIn) && expiresIn > 0
      ? Math.floor(Date.now() / 1000) + expiresIn
      : undefined,
  };
}

function portalErrorMessage(error: unknown) {
  if (!(error instanceof Error)) return "Unknown error";

  try {
    const parsed = JSON.parse(error.message) as { readonly message?: string };
    return parsed.message ?? error.message;
  } catch {
    return error.message;
  }
}

function portalAuthErrorMessage(error: unknown, t: PortalCopy) {
  return portalErrorMessage(error) || t.sessionExpired;
}

function isPortalUserConfirmed(user: PortalUser | undefined) {
  return Boolean(user?.confirmed_at ?? user?.email_confirmed_at);
}

interface LanguageSwitcherProps {
  readonly lang: Lang;
  readonly setLang: (lang: Lang) => void;
  readonly variant?: "default" | "toolbar";
  readonly disabled?: boolean;
}

function LanguageSwitcher({ lang, setLang, variant = "default", disabled = false }: LanguageSwitcherProps) {
  const isToolbar = variant === "toolbar";
  return (
    <div className={isToolbar ? "segmented currency toolbar-language-switcher" : "language-switcher"} aria-label="Language">
      {(["en", "uk"] as const).map((option) => (
        <button
          key={option}
          type="button"
          className={option === lang ? (isToolbar ? "selected" : "active") : ""}
          onClick={() => setLang(option)}
          disabled={disabled}
          aria-pressed={option === lang}
        >
          {option.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

function SkeletonBlock({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return <span className={`skeleton ${className}`} style={style} aria-hidden="true" />;
}

function SkeletonText({ width = "100%", height = "1em" }: { width?: string; height?: string }) {
  return <SkeletonBlock className="skeleton-text" style={{ "--skeleton-width": width, "--skeleton-height": height } as React.CSSProperties} />;
}

function DisabledInfoIcon({ className, size = 16 }: { readonly className: string; readonly size?: number }) {
  return (
    <button type="button" className={className} disabled aria-hidden="true" tabIndex={-1}>
      <Info size={size} />
    </button>
  );
}

type ChartSkeletonVariant = "paired" | "paired-line" | "dual-axis-line" | "stacked";

function ChartSkeleton({
  variant = "paired",
  inspectorItemCount = 2,
  inspectorColumnCount = 1,
  inspectorProjectionToggle = false,
}: {
  readonly variant?: ChartSkeletonVariant;
  readonly inspectorItemCount?: number;
  readonly inspectorColumnCount?: number;
  readonly inspectorProjectionToggle?: boolean;
}) {
  const isPaired = variant !== "stacked";
  const hasLine = variant === "paired-line" || variant === "dual-axis-line";
  const hasRightAxis = variant === "dual-axis-line";
  const axisPositions = [0, 25, 50, 75, 100];
  const periods = Array.from({ length: 40 });
  return (
    <>
      <div className={`chart-skeleton chart-skeleton-${variant}`} aria-busy="true">
        <div className="chart-skeleton-y-axis chart-skeleton-y-axis-left" aria-hidden="true">
          {axisPositions.map((position) => (
            <span className="chart-skeleton-axis-label" style={{ top: `${position}%` }} key={position}>
              <SkeletonText width={hasRightAxis ? "34px" : "24px"} height="7px" />
            </span>
          ))}
        </div>
        {hasRightAxis ? (
          <div className="chart-skeleton-y-axis chart-skeleton-y-axis-right" aria-hidden="true">
            {axisPositions.map((position) => (
              <span className="chart-skeleton-axis-label" style={{ top: `${position}%` }} key={position}>
                <SkeletonText width="22px" height="7px" />
              </span>
            ))}
          </div>
        ) : null}
        <div className="chart-skeleton-plot" aria-hidden="true">
          <div className="chart-skeleton-grid">
            {axisPositions.map((position) => <span style={{ top: `${position}%` }} key={position} />)}
          </div>
          <div className="chart-skeleton-periods">
            {periods.map((_, index) => (
              <span className={`chart-skeleton-period skeleton-period-${(index % 8) + 1}`} key={index}>
                <SkeletonBlock className="skeleton-bar skeleton-bar-primary" />
                {isPaired ? <SkeletonBlock className="skeleton-bar skeleton-bar-secondary" /> : null}
                {hasLine ? <SkeletonBlock className="skeleton-line-point" /> : null}
              </span>
            ))}
          </div>
        </div>
        <div className="chart-skeleton-x-axis" aria-hidden="true">
          <div className="chart-skeleton-x-labels">
            {periods.map((_, index) => (
              <span key={index}><SkeletonText width="24px" height="7px" /></span>
            ))}
          </div>
        </div>
      </div>
      <ChartInspectorSkeleton itemCount={inspectorItemCount} columnCount={inspectorColumnCount} projectionToggle={inspectorProjectionToggle} />
    </>
  );
}

/** Header texts of the data table, shared with its skeleton so that the column widths match. */
function tableColumnLabels(period: "monthly" | "daily", currency: Currency, lang: Lang): Record<TableSortColumn, string> {
  const t = i18n[lang];
  const kwh = energyUnit(lang);
  const money = currencyUnit(currency);
  return {
    date: period === "daily" ? t.tableDay : t.month,
    production: `${t.production} (${kwh})`,
    export: `${t.export} (${kwh})`,
    import: `${t.import} (${kwh})`,
    consumed: `${t.consumed} (${kwh})`,
    losses: `${t.losses} (${kwh})`,
    balance: `${t.balance} (${kwh})`,
    exportPrice: `${t.netExport} (${money}/${kwh})`,
    importPrice: `${t.import} (${money}/${kwh})`,
    netPayment: `${t.netPayment} (${money})`,
    fines: `${paymentCopy(lang).fines} (${money})`,
    roi: `${t.roi} (${money})`,
    usdRate: "USD/UAH",
  };
}

interface DataTableSkeletonColumn {
  readonly column: TableSortColumn;
  /** Typical value. It is not visible, it only gives the placeholder its size. */
  readonly value: string;
  /** Missing when the footer never sums the column. */
  readonly total?: string;
  readonly hasHeaderInfo?: boolean;
  readonly hasValueInfo?: boolean;
  readonly hasTotalInfo?: boolean;
}

const DATA_TABLE_SKELETON_COLUMNS: readonly DataTableSkeletonColumn[] = [
  { column: "date", value: "00.0000" },
  { column: "production", value: "0,000.00", total: "00,000.00" },
  { column: "export", value: "0,000.00", total: "00,000.00", hasValueInfo: true },
  { column: "import", value: "000.00", total: "0,000.00", hasValueInfo: true },
  { column: "consumed", value: "0,000.00", total: "00,000.00", hasValueInfo: true, hasTotalInfo: true },
  { column: "losses", value: "000.00", total: "0,000.00", hasValueInfo: true },
  { column: "balance", value: "-0,000.00", total: "-00,000.00" },
  { column: "exportPrice", value: "0.00", hasValueInfo: true },
  { column: "importPrice", value: "0.00 / 0.00", hasHeaderInfo: true },
  { column: "netPayment", value: "0,000.00", total: "00,000.00", hasHeaderInfo: true },
  { column: "fines", value: "000.00", total: "0,000.00", hasHeaderInfo: true, hasValueInfo: true },
  { column: "roi", value: "00,000.00", total: "00,000.00", hasHeaderInfo: true, hasValueInfo: true },
  { column: "usdRate", value: "00.00", hasHeaderInfo: true },
];

/** Placeholder with the exact size of the given text. */
function TableTextSkeleton({ text }: { readonly text: string }) {
  return <span className="skeleton table-text-skeleton" aria-hidden="true">{text}</span>;
}

interface DataTableSkeletonProps {
  readonly period: "monthly" | "daily";
  readonly currency: Currency;
  readonly rowCount?: number;
}

function DataTableSkeleton({ period, currency, rowCount = 12 }: DataTableSkeletonProps) {
  const lang = useLanguage();
  const labels = tableColumnLabels(period, currency, lang);
  const columns = DATA_TABLE_SKELETON_COLUMNS.filter(({ column }) => period === "monthly" || column !== "fines");
  const renderValue = (text: string, hasInfo = false) => hasInfo ? (
    <span className="table-value-info">
      <TableTextSkeleton text={text} />
      <DisabledInfoIcon className="table-info-button" size={14} />
    </span>
  ) : <TableTextSkeleton text={text} />;

  return (
    <div className={`table-wrap data-table-scroll-source data-table-scroll-source-${period}`} aria-busy="true">
      <table className={period === "monthly" ? "monthly-data-table" : undefined}>
        <thead>
          <tr>
            {columns.map(({ column, hasHeaderInfo }) => (
              <th key={column} aria-sort={column === "date" ? "descending" : undefined}>
                <span className="table-heading">
                  <TableTextSkeleton text={labels[column]} />
                  {hasHeaderInfo ? <DisabledInfoIcon className="table-info-button" size={14} /> : null}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rowCount }, (_, rowIndex) => (
            <tr key={rowIndex}>
              {columns.map(({ column, value, hasValueInfo }) => column === "date"
                ? <th key={column}><TableTextSkeleton text={period === "daily" ? formatDayLabel(new Date(), lang) : value} /></th>
                : <td key={column}>{renderValue(value, hasValueInfo)}</td>)}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            {columns.map(({ column, total, hasTotalInfo }) => column === "date"
              ? <th key={column}><TableTextSkeleton text={i18n[lang].total} /></th>
              : total
                ? <td key={column}>{renderValue(total, hasTotalInfo)}</td>
                : <td key={column} className="muted">-</td>)}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function PlantComparisonSection({
  activePlantId,
  availablePlantIds,
  selection,
  plantComparisonMode,
  plantComparisonMonth,
  plantComparisonMonthOptions,
  plantComparisonYear,
  plantComparisonYearOptions,
  onSelectionChange,
  setPlantComparisonMode,
  setPlantComparisonMonth,
  setPlantComparisonYear,
  onCompare,
  result,
  isLoading,
  t,
  currency,
  lang,
  onDeltaInfo,
}: {
  readonly activePlantId: string;
  readonly availablePlantIds: readonly string[];
  readonly selection: PlantComparisonSelection;
  readonly plantComparisonMode: PlantComparisonMode;
  readonly plantComparisonMonth: string;
  readonly plantComparisonMonthOptions: readonly (readonly [string, string])[];
  readonly plantComparisonYear: string;
  readonly plantComparisonYearOptions: readonly string[];
  readonly onSelectionChange: (selection: PlantComparisonSelection) => void;
  readonly setPlantComparisonMode: (mode: PlantComparisonMode) => void;
  readonly setPlantComparisonMonth: (month: string) => void;
  readonly setPlantComparisonYear: (year: string) => void;
  readonly onCompare: () => void;
  readonly result: PlantComparisonResult | null;
  readonly isLoading: boolean;
  readonly t: Record<string, string>;
  readonly currency: Currency;
  readonly lang: Lang;
  readonly onDeltaInfo: (title: string, body: React.ReactNode) => void;
}) {
  const compareDisabled =
    isLoading ||
    selection.plantIds.length < MIN_COMPARISON_PLANTS ||
    (plantComparisonMode === "monthly" ? !plantComparisonYear : !plantComparisonMonth);

  return (
    <div className="plant-comparison-view">
      <section className="plant-comparison-section" aria-busy={isLoading}>
      <div className="section-heading">
        <div>
          <h2>{t.plantComparison}</h2>
        </div>
        <div className="segmented plant-comparison-mode" aria-label={t.plantComparison}>
          {(["monthly", "daily"] as PlantComparisonMode[]).map((mode) => (
            <button key={mode} type="button" disabled={isLoading} className={plantComparisonMode === mode ? "selected" : ""}
              aria-pressed={plantComparisonMode === mode} onClick={() => setPlantComparisonMode(mode)}>
              {mode === "daily" ? t.compareDaily : t.compareMonthly}
            </button>
          ))}
        </div>
      </div>
      <div className="plant-comparison-controls">
        {plantComparisonMode === "monthly" ? (
          <label>
            <span>{t.compareYear}</span>
            <div className="plant-comparison-select-wrap">
              <select value={plantComparisonYear} disabled={isLoading} onChange={(event) => setPlantComparisonYear(event.target.value)}>
                {plantComparisonYearOptions.map((year) => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
              </select>
            </div>
          </label>
        ) : (
          <label>
            <span>{t.compareMonth}</span>
            <div className="plant-comparison-select-wrap">
              <select value={plantComparisonMonth} disabled={isLoading} onChange={(event) => setPlantComparisonMonth(event.target.value)}>
                {plantComparisonMonthOptions.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </label>
        )}
        <ComparisonPlantPicker available={availablePlantIds} activeId={activePlantId} selection={selection}
          lang={lang} disabled={isLoading} onChange={onSelectionChange} />
        <button
          type="button"
          className="compare-action-button"
          onClick={onCompare}
          disabled={compareDisabled}
        >
          {isLoading ? <RefreshCw size={16} className="is-spinning" aria-hidden="true" /> : <GitCompareArrows size={16} aria-hidden="true" />}
          <span>{t.compare}</span>
        </button>
      </div>
      </section>
      {result ? <PlantPeriodComparisonCharts
        entries={result.entries}
        mode={result.mode}
        period={result.period}
        activePlantId={activePlantId}
        referenceId={selection.referenceId}
        t={t}
        currency={currency}
        lang={lang}
        onDeltaInfo={onDeltaInfo}
      /> : null}
    </div>
  );
}

function PlantPeriodComparisonCharts({
  entries,
  mode,
  period,
  activePlantId,
  referenceId,
  t,
  currency,
  lang,
  onDeltaInfo,
}: {
  readonly entries: readonly PlantComparisonEntry[];
  readonly mode: PlantComparisonMode;
  readonly period: string;
  readonly activePlantId: string;
  readonly referenceId: string;
  readonly t: Record<string, string>;
  readonly currency: Currency;
  readonly lang: Lang;
  readonly onDeltaInfo: (title: string, body: React.ReactNode) => void;
}) {
  const periodPlants: readonly ComparisonPeriodPlant[] = entries.map(({ data, plantId }, index) => ({
    ...data,
    plantId,
    color: comparisonColors[index],
    pvs: data?.pvs ?? [],
    scopes: data?.scopes ?? [],
    readFailed: !data,
    rows: data ? (
      mode === "monthly"
        ? data.rows.filter((row) => String(row.date.getFullYear()) === period)
        : data.dailyRows.filter((row) => monthKey(row.date) === period)
    ) : [],
    offGridHours: gridOffHours(data?.gridDays ?? [], period, mode),
  }));
  const fromRows = (value: (row: MonthRow) => number | undefined) => (plant: ComparisonPeriodPlant) =>
    new Map(plant.rows.map((row) => [comparisonPeriodKey(row.date, mode), value(row)]));

  const items = [
    {
      title: t.production,
      readings: fromRows((row) => row.production),
      format: (value: number) => formatKwh(value, lang),
      unit: energyUnit(lang),
      higherIsBetter: true,
      capacityContext: true,
    },
    {
      title: t.export,
      readings: fromRows((row) => exportTotal(row)),
      format: (value: number) => formatKwh(value, lang),
      unit: energyUnit(lang),
      higherIsBetter: true,
    },
    {
      title: t.import,
      readings: fromRows((row) => row.importTotal),
      format: (value: number) => formatKwh(value, lang),
      unit: energyUnit(lang),
      higherIsBetter: false,
    },
    {
      title: t.consumed,
      readings: fromRows((row) => row.consumedTotal),
      format: (value: number) => formatKwh(value, lang),
      unit: energyUnit(lang),
      higherIsBetter: false,
    },
    {
      title: t.losses,
      readings: fromRows((row) => row.lossesDay === undefined || row.lossesNight === undefined ? undefined : lossesTotal(row)),
      format: (value: number) => formatKwh(value, lang),
      unit: energyUnit(lang),
      higherIsBetter: false,
    },
    {
      title: t.balance,
      readings: fromRows((row) => row.balance),
      format: (value: number) => formatKwh(value, lang),
      unit: energyUnit(lang),
      higherIsBetter: false,
      invertDeltaSign: true,
      invertScale: true,
    },
    {
      title: t.roi,
      readings: fromRows((row) => rowRoiMoney(row, currency)),
      format: (value: number) => formatDisplayMoney(value, currency, lang),
      unit: currencyUnit(currency),
      higherIsBetter: true,
    },
    {
      title: t.netPayment,
      readings: fromRows((row) => moneyFromUah(row.electricityPayment, currency, row.usdRate)),
      format: (value: number) => formatDisplayMoney(value, currency, lang),
      unit: currencyUnit(currency),
      higherIsBetter: true,
    },
    {
      title: t.gridOutages,
      readings: (plant: ComparisonPeriodPlant) => plant.offGridHours,
      format: (value: number) => `${value < 0 ? "-" : ""}${formatGridDuration(Math.round(Math.abs(value) * HOUR_MS), lang, "minute")}`,
      unit: lang === "uk" ? "год" : "h",
      higherIsBetter: false,
    },
  ];

  const updatedPlants = periodPlants.filter((plant) => plant.plantId !== activePlantId && plant.sheetUpdatedAt);
  return (
    <>
    {periodPlants.some((plant) => plant.projectionIssue === "invalid-history")
      ? <div className="notice projection-warning">{t.invalidPvHistory}</div>
      : null}
    {periodPlants.some((plant) => plant.rows.length || plant.offGridHours.size) ? <section className="chart-grid plant-comparison-chart-grid">
      {items.map((item) => (
        <PlantPeriodLineChart
          key={item.title}
          plants={periodPlants}
          referenceId={referenceId}
          mode={mode}
          readings={item.readings}
          format={item.format}
          unit={item.unit}
          higherIsBetter={item.higherIsBetter}
          invertDeltaSign={item.invertDeltaSign}
          invertScale={item.invertScale}
          capacityContext={item.capacityContext}
          metricTitle={item.title}
          lang={lang}
          onDeltaInfo={onDeltaInfo}
        />
      ))}
    </section> : <div className="notice">{periodPlants.every((plant) => plant.readFailed) ? t.comparisonReadFailed : t.comparisonNoData}</div>}
    {updatedPlants.length ? <div className="comparison-updates">
      <span>{t.updated}:</span>
      <ul>{updatedPlants.map(({ plantId, sheetUpdatedAt }) => (
        <li key={plantId}>{plantId} · {sheetUpdatedAt && formatDateTimeLabel(sheetUpdatedAt, lang)}</li>
      ))}</ul>
    </div> : null}
    </>
  );
}

interface ComparisonPeriodPlant {
  readonly plantId: string;
  readonly color: string;
  readonly readFailed: boolean;
  readonly rows: readonly MonthRow[];
  readonly offGridHours: ReadonlyMap<string, number>;
  readonly launchDate?: Date;
  readonly capacityKwp?: number;
  readonly modules?: number;
  readonly pvs: readonly PvField[];
  readonly scopes: readonly string[];
  readonly projection?: ProductionProjection | null;
  readonly projectionIssue?: DataState["projectionIssue"];
  readonly sheetUpdatedAt?: Date;
}

function comparisonPeriodKey(date: Date, mode: PlantComparisonMode) {
  return mode === "monthly" ? monthKey(date) : dateKey(date);
}

function comparisonPeriodDate(key: string) {
  return new Date(`${key.length === 7 ? `${key}-01` : key}T00:00:00`);
}

const comparisonColors = [colors.amber, colors.blue, colors.green, colors.rose, colors.indigo] as const;

function PlantPeriodLineChart({
  plants,
  referenceId,
  mode,
  readings,
  format,
  unit,
  higherIsBetter,
  invertDeltaSign,
  invertScale,
  capacityContext,
  metricTitle,
  lang,
  onDeltaInfo,
}: {
  readonly plants: readonly ComparisonPeriodPlant[];
  readonly referenceId: string;
  readonly mode: PlantComparisonMode;
  readonly readings: (plant: ComparisonPeriodPlant) => ReadonlyMap<string, number | undefined>;
  readonly format: (value: number) => string;
  readonly unit: string;
  readonly higherIsBetter: boolean;
  readonly invertDeltaSign?: boolean;
  readonly invertScale?: boolean;
  readonly capacityContext?: boolean;
  readonly metricTitle: string;
  readonly lang: Lang;
  readonly onDeltaInfo: (title: string, body: React.ReactNode) => void;
}) {
  const isMobile = useMediaQuery("(max-width: 820px)");
  const readingsByPlant = useMemo(() => new Map(plants.map((plant) => [plant.plantId, readings(plant)])), [plants, readings]);
  const periodKeys = useMemo(() => {
    const observed = plants.flatMap((plant) => [
      ...plant.rows.map((row) => comparisonPeriodKey(row.date, mode)),
      ...(readingsByPlant.get(plant.plantId)?.keys() ?? []),
    ]).sort();
    const keys = calendarPeriods([observed[0] ?? "", observed.at(-1) ?? ""], mode);
    return isMobile ? keys.reverse() : keys;
  }, [isMobile, mode, plants, readingsByPlant]);
  const latestPeriod = [...periodKeys].sort().at(-1);
  const [chartScrollRef, chartViewportWidth] = useDesktopChartEndScroll(
    isMobile,
    true,
    periodKeys.length,
    periodKeys[0],
    latestPeriod,
  );
  const height = 280;
  const pad = { left: 40, right: 0, top: 18, bottom: 42 };
  const dimensions = chartDimensionsForItemCount(periodKeys.length, isMobile, true, pad.left, pad.right, chartViewportWidth);
  const width = dimensions.width;
  const innerH = height - pad.top - pad.bottom;
  const band = dimensions.band;
  const plotStart = dimensions.plotStart;
  const values = [...readingsByPlant.values()].flatMap((reading) => [...reading.values()])
    .filter((item): item is number => item !== undefined && Number.isFinite(item));
  const usesMwhAxis = unit === energyUnit(lang) && values.some(shouldDisplayMwh);
  const rawMin = Math.min(...values, 0);
  const rawMax = Math.max(...values, 1);
  const spread = rawMax - rawMin || 1;
  const min = rawMin < 0 ? rawMin - spread * 0.04 : 0;
  const max = rawMax + spread * 0.04;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((tick) => min + (max - min) * tick);
  const x = (date: string) => {
    const index = Math.max(0, periodKeys.indexOf(date));
    return plotStart + index * band + band / 2;
  };
  const y = (item: number) => {
    const ratio = (item - min) / (max - min || 1);
    return invertScale ? pad.top + ratio * innerH : pad.top + innerH - ratio * innerH;
  };
  const tablePlants = useMemo(() => [...plants].sort((a, b) =>
    Number(b.plantId === referenceId) - Number(a.plantId === referenceId)), [plants, referenceId]);
  const inspectors = useMemo(
    () =>
      new Map(
        periodKeys.map((periodKey) => {
          const date = comparisonPeriodDate(periodKey);
          const reference = readingsByPlant.get(referenceId)?.get(periodKey);
          return [
            periodKey,
            {
              month: mode === "monthly" ? formatMonthYear(date, lang) : formatDayLabel(date, lang),
              hideHeader: true,
              columnWidths: ["40%", "60%"],
              items: tablePlants.map((plant) => {
                const actual = readingsByPlant.get(plant.plantId)?.get(periodKey);
                const isReference = plant.plantId === referenceId;
                const delta = isReference ? undefined : comparisonMetricDelta(actual, reference);
                return {
                  label: plant.plantId,
                  subLabel: isReference ? i18n[lang].comparisonReference : undefined,
                  value: actual !== undefined && Number.isFinite(actual) ? format(actual)
                    : plant.readFailed ? i18n[lang].comparisonReadFailed : i18n[lang].comparisonNoData,
                  valueDelta: delta ? {
                    text: [
                      delta.percent === undefined ? undefined : formatSignedPercent(comparisonDisplayDelta(delta.percent, invertDeltaSign)),
                      formatSignedValue(comparisonDisplayDelta(delta.change, invertDeltaSign), format),
                    ].filter(Boolean).join(", "),
                    tone: comparisonDeltaTone(delta.change, higherIsBetter),
                    title: `${i18n[lang].delta} · ${i18n[lang].comparisonReference}: ${referenceId}`,
                  } : undefined,
                  color: plant.color,
                };
              }),
            },
          ];
        }),
      ),
    [format, higherIsBetter, invertDeltaSign, lang, mode, periodKeys, readingsByPlant, referenceId, tablePlants],
  );
  const { selection, selectedKey: selectedPeriod, target } = useChartInspector(inspectors, latestPeriod);
  const openProductionDetails = () => {
    if (!selection || !selectedPeriod) return;
    const production = tablePlants.map((plant) => {
      const row = plant.rows.find(({ date }) => comparisonPeriodKey(date, mode) === selectedPeriod);
      return {
        plantId: plant.plantId,
        color: plant.color,
        actual: row?.production,
        capacity: row
          ? dateWeightedProjectionCapacity([row], plant.projection, plant.launchDate) ?? plant.capacityKwp
          : undefined,
        expected: row ? expectedProductionForRow(row, plant.projection, plant.launchDate) : undefined,
        pvs: plant.pvs,
        scopes: plant.scopes,
      };
    });
    onDeltaInfo(`${metricTitle} · ${selection.month}`,
      <ProductionCapacityInfo readings={production} referenceId={referenceId} mode={mode} lang={lang} />);
  };

  return (
    <article className="plant-comparison-chart chart-panel">
      <div className="chart-head chart-head-without-legend">
        <div className="chart-title">
          <h2>{metricTitle}</h2>
          {capacityContext && selection ? (
            <div className="chart-title-actions">
              <button
                type="button"
                className="chart-summary-info-button chart-panel-info-button"
                aria-label={lang === "uk" ? "Деталі генерації" : "Production details"}
                onClick={openProductionDetails}
              >
                <Info size={14} />
              </button>
            </div>
          ) : null}
        </div>
      </div>
      <div className="fixed-axis-chart-wrap">
        <FixedChartAxis
          ticks={ticks}
          topForValue={(tick) => ((y(tick) - pad.top) / innerH) * 100}
          formatValue={usesMwhAxis ? (tick) => formatNumber(tick / 1000, 2) : undefined}
        />
        <div className={`${chartScrollClassName(periodKeys.length, true)} plant-line-chart-scroll`} ref={chartScrollRef}>
          <svg className="chart plant-line-chart" viewBox={`0 0 ${width} ${height}`} role="img" style={{ width, maxWidth: "none" }}>
            <g className="grid">
              {ticks.map((tick) => (
                <line key={tick} x1={0} x2={width} y1={y(tick)} y2={y(tick)} />
              ))}
            </g>
          {min < 0 && max > 0 ? <line className="plant-line-zero" x1={pad.left} x2={width - pad.right} y1={y(0)} y2={y(0)} /> : null}
          {plants.map((plant) => {
            const points = periodKeys.map((key, index) => {
              const actual = readingsByPlant.get(plant.plantId)?.get(key);
              return actual !== undefined && Number.isFinite(actual)
                ? { key, x: plotStart + index * band + band / 2, y: y(actual) }
                : undefined;
            });
            const path = points.map((point, index) => point
              ? `${points[index - 1] ? "L" : "M"} ${point.x} ${point.y}` : "").join(" ");
            return (
              <g key={plant.plantId}>
                {path.trim() ? <path d={path} fill="none" stroke={plant.color}
                  strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" /> : null}
                {points.map((point, index) => {
                  if (!point || (point.key !== selectedPeriod && (points[index - 1] || points[index + 1]))) return null;
                  return (
                    <circle
                      key={point.key}
                      className="plant-line-dot"
                      cx={point.x}
                      cy={point.y}
                      r={point.key === selectedPeriod ? "4.5" : "3"}
                      fill={plant.color}
                    />
                  );
                })}
              </g>
            );
          })}
          {periodKeys.map((periodKey) => {
            const inspector = inspectors.get(periodKey);
            const date = comparisonPeriodDate(periodKey);
            const xPosition = x(periodKey);
            const targetX = plotStart + periodKeys.indexOf(periodKey) * band;
            return (
              <g key={periodKey}>
                {inspector && (
                  <MonthTarget
                    x={targetX}
                    y={pad.top}
                    width={band}
                    height={innerH}
                    periodKey={periodKey}
                    active={selectedPeriod === periodKey}
                    target={target}
                  />
                )}
                <text className="plant-line-day-label" x={xPosition} y={height - 14} textAnchor="middle">
                  {mode === "monthly" ? formatMonthShortOnly(date, lang) : formatDayOnlyLabel(date, lang)}
                </text>
              </g>
            );
          })}
            <text x={width - pad.right} y={pad.top + 4} textAnchor="end" className="plant-line-unit">
              {usesMwhAxis ? "MWh" : unit}
            </text>
          </svg>
        </div>
      </div>
      <ChartInspector
        selection={selection}
        hint={periodKeys.length ? i18n[lang].tapBarOrDot : i18n[lang].comparisonNoData}
      />
    </article>
  );
}

function PlantComparisonCharts({
  plants,
  activePlantId,
  t,
  currency,
  lang,
}: {
  readonly plants: readonly {
    readonly plantId: string;
    readonly selectedDate: string;
    readonly row?: MonthRow;
  }[];
  readonly activePlantId: string;
  readonly t: Record<string, string>;
  readonly currency: Currency;
  readonly lang: Lang;
}) {
  if (!plants.length) return null;

  const items = [
    {
      title: t.production,
      values: plants.map((plant) => plant.row?.production ?? 0),
      format: (value: number) => formatKwh(value, lang),
      color: colors.amber,
      tone: () => "muted",
      barColor: () => colors.amber,
    },
    {
      title: t.export,
      values: plants.map((plant) => (plant.row ? exportTotal(plant.row) : undefined) ?? 0),
      format: (value: number) => formatKwh(value, lang),
      color: colors.green,
      tone: () => "muted",
      barColor: () => colors.green,
    },
    {
      title: t.import,
      values: plants.map((plant) => plant.row?.importTotal ?? 0),
      format: (value: number) => formatKwh(value, lang),
      color: colors.blue,
      tone: () => "muted",
      barColor: () => colors.blue,
    },
    {
      title: t.importDay,
      values: plants.map((plant) => plant.row?.importDay ?? 0),
      format: (value: number) => formatKwh(value, lang),
      color: colors.blue,
      tone: () => "muted",
      barColor: () => colors.blue,
    },
    {
      title: t.importNight,
      values: plants.map((plant) => plant.row?.importNight ?? 0),
      format: (value: number) => formatKwh(value, lang),
      color: colors.indigo,
      tone: () => "muted",
      barColor: () => colors.indigo,
    },
    {
      title: t.consumed,
      values: plants.map((plant) => plant.row?.consumedTotal ?? 0),
      format: (value: number) => formatKwh(value, lang),
      color: colors.mint,
      tone: () => "muted",
      barColor: () => colors.mint,
    },
    {
      title: t.consumedDay,
      values: plants.map((plant) => plant.row?.consumedDay ?? 0),
      format: (value: number) => formatKwh(value, lang),
      color: colors.blue,
      tone: () => "muted",
      barColor: () => colors.blue,
    },
    {
      title: t.consumedNight,
      values: plants.map((plant) => plant.row?.consumedNight ?? 0),
      format: (value: number) => formatKwh(value, lang),
      color: colors.indigo,
      tone: () => "muted",
      barColor: () => colors.indigo,
    },
    {
      title: t.balance,
      values: plants.map((plant) => plant.row?.balance ?? 0),
      format: (value: number) => formatKwh(value, lang),
      color: colors.ink,
      tone: (value: number) => (value < 0 ? "positive" : value > 0 ? "negative" : "muted"),
      barColor: (value: number) => (value < 0 ? colors.green : value > 0 ? colors.rose : colors.ink),
    },
    {
      title: t.roi,
      values: plants.map((plant) => (plant.row ? rowRoiMoney(plant.row, currency) : 0)),
      format: (value: number) => formatDisplayMoney(value, currency, lang),
      color: colors.green,
      tone: (value: number) => (value > 0 ? "positive" : value < 0 ? "negative" : "muted"),
      barColor: (value: number) => (value >= 0 ? colors.green : colors.rose),
    },
    {
      title: t.netPayment,
      values: plants.map((plant) => (plant.row ? moneyFromUah(plant.row.electricityPayment, currency, plant.row.usdRate) : 0)),
      format: (value: number) => formatDisplayMoney(value, currency, lang),
      color: colors.blue,
      tone: (value: number) => (value > 0 ? "positive" : value < 0 ? "negative" : "muted"),
      barColor: (value: number) => (value >= 0 ? colors.blue : colors.rose),
    },
  ];

  return (
    <div className="plant-comparison-chart-grid">
      {items.map((item) => (
        <article className="plant-comparison-chart chart-panel" key={item.title}>
          <h3>{item.title}</h3>
          <div className="comparison-bars">
            {plants.map((plant, index) => (
              <ComparisonBar
                key={`${item.title}-${plant.plantId}-${plant.selectedDate}-${index}`}
                label={plant.plantId}
                detail={plant.row ? formatDayLabel(plant.row.date, lang) : plant.selectedDate || "-"}
                value={item.values[index] ?? 0}
                formattedValue={item.format(item.values[index] ?? 0)}
                max={Math.max(...item.values.map((value) => Math.abs(value)), 1)}
                color={item.barColor(item.values[index] ?? 0)}
                tone={item.tone(item.values[index] ?? 0)}
                isActive={plant.plantId === activePlantId}
              />
            ))}
          </div>
        </article>
      ))}
    </div>
  );
}

function ComparisonBar({
  label,
  detail,
  value,
  formattedValue,
  max,
  color,
  tone,
  isActive,
}: {
  readonly label: string;
  readonly detail: string;
  readonly value: number;
  readonly formattedValue: string;
  readonly max: number;
  readonly color: string;
  readonly tone: string;
  readonly isActive: boolean;
}) {
  const lang = useLanguage();
  const width = `${chartLevel(value, max)}%`;

  return (
    <div className="comparison-bar-row">
      <div className="comparison-bar-label">
        <span className="comparison-bar-name">
          <strong>{label}</strong>
          {isActive ? <i>{i18n[lang].activePlant}</i> : null}
        </span>
        <small>{detail}</small>
      </div>
      <div className="comparison-bar-track">
        <i style={{ width, minWidth: value === 0 ? 0 : undefined, background: color }} />
      </div>
      <b className={tone}>{formattedValue}</b>
    </div>
  );
}

interface ChartSummaryItem {
  readonly label: string;
  readonly value: React.ReactNode;
}

type ChartLegendItem = readonly [
  label: string,
  color: string,
  value?: React.ReactNode,
  infoLabel?: string,
  onInfo?: () => void,
];

interface ChartSummaryProps {
  readonly items: readonly ChartSummaryItem[];
  readonly infoLabel?: string;
  readonly onInfo?: () => void;
}

function ChartSummary({ items, infoLabel, onInfo }: ChartSummaryProps) {
  return (
    <dl className="chart-summary">
      {items.map((item, index) => (
        <div key={`${item.label}-${index}`}>
          <dt>{item.label}</dt>
          <dd>
            <strong>{item.value}</strong>
            {index === 0 && onInfo ? (
              <button type="button" className="chart-summary-info-button" aria-label={infoLabel ?? item.label} onClick={onInfo}>
                <Info size={14} />
              </button>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ChartPanel({
  title,
  titleMeta,
  legend,
  children,
  className,
  headerActions,
  infoLabel,
  onInfo,
  infoDisabled = false,
  summary,
  summaryInfoLabel,
  onSummaryInfo,
  totalSummary,
  totalSummaryLoading = false,
  totalSummarySkeletonItemCount = 2,
  totalSummarySkeletonColumnCount = 1,
}: {
  readonly title: string;
  readonly titleMeta?: string;
  readonly legend: readonly ChartLegendItem[];
  readonly children: React.ReactNode;
  readonly className?: string;
  readonly headerActions?: React.ReactNode;
  readonly infoLabel?: string;
  readonly onInfo?: () => void;
  readonly infoDisabled?: boolean;
  readonly summary?: readonly ChartSummaryItem[];
  readonly summaryInfoLabel?: string;
  readonly onSummaryInfo?: () => void;
  readonly totalSummary?: ChartInspectorSelection;
  readonly totalSummaryLoading?: boolean;
  readonly totalSummarySkeletonItemCount?: number;
  readonly totalSummarySkeletonColumnCount?: number;
}) {
  return (
    <article className={`chart-panel${className ? ` ${className}` : ""}`}>
      <div className={`chart-head${summary ? " chart-head-with-summary" : ""}${legend.length ? "" : " chart-head-without-legend"}`}>
        <div className="chart-title">
          <h2>
            {title}
            {titleMeta ? <span className="chart-title-meta"> · {titleMeta}</span> : null}
          </h2>
          {headerActions || onInfo ? (
            <div className="chart-title-actions">
              {headerActions}
              {onInfo ? (
                <button type="button" className="chart-summary-info-button chart-panel-info-button" aria-label={infoLabel ?? title} onClick={onInfo} disabled={infoDisabled}>
                  <Info size={14} />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        {summary ? <ChartSummary items={summary} infoLabel={summaryInfoLabel} onInfo={onSummaryInfo} /> : null}
        {legend.length ? (
          <div className={`legend${legend.some(([, , value]) => value !== undefined) ? " legend-with-values" : ""}`}>
            {legend.map(([label, color, value, infoLabel, onInfo]) => (
              <span className="legend-item" key={label}>
                <i style={{ background: color }} />
                <span className="legend-label">{label}</span>
                {value !== undefined ? <strong>{value}</strong> : null}
                {onInfo ? (
                  <button type="button" className="legend-info-button" aria-label={infoLabel ?? label} onClick={onInfo}>
                    <Info size={14} />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {children}
      {totalSummaryLoading ? (
        <ChartInspectorSkeleton
          itemCount={totalSummarySkeletonItemCount}
          columnCount={totalSummarySkeletonColumnCount}
        />
      ) : totalSummary ? (
        <ChartInspector selection={totalSummary} hint="" />
      ) : null}
    </article>
  );
}

function axisMax(values: number[]) {
  const max = Math.max(...values.filter((value) => Number.isFinite(value)), 0);
  if (max <= 0) return 1;
  const buffered = max * 1.02;
  const magnitude = 10 ** Math.floor(Math.log10(buffered));
  const step = magnitude / 10;
  return Math.ceil(buffered / step) * step;
}

function axisTicksWithZero(min: number, max: number, height: number) {
  const range = max - min || 1;
  const tickGap = 48;
  const negativeIntervals = min < 0 ? Math.max(1, Math.round((height * Math.abs(min)) / range / tickGap)) : 0;
  const positiveIntervals = max > 0 ? Math.max(1, Math.round((height * max) / range / tickGap)) : 0;
  const negativeTicks = Array.from(
    { length: negativeIntervals },
    (_, index) => min + (Math.abs(min) * index) / negativeIntervals,
  );
  const positiveTicks = Array.from(
    { length: positiveIntervals },
    (_, index) => (max * (index + 1)) / positiveIntervals,
  );
  return [...negativeTicks, 0, ...positiveTicks];
}

interface ChartInspectorItem {
  readonly label: string;
  readonly subLabel?: string;
  readonly value: React.ReactNode;
  readonly valueDelta?: {
    readonly text: string;
    readonly tone: string;
    readonly title: string;
  };
  readonly cells?: readonly React.ReactNode[];
  readonly cellTitles?: readonly (string | undefined)[];
  readonly cellClassNames?: readonly (string | undefined)[];
  readonly color: string;
  readonly wide?: boolean;
}

interface ChartInspectorSelection {
  readonly month: string;
  readonly hideHeader?: boolean;
  readonly responsiveComparison?: boolean;
  readonly delta?: string;
  readonly deltaTone?: string;
  readonly deltaInFooter?: boolean;
  readonly deltaLabel?: string;
  readonly infoLabel?: string;
  readonly infoAction?: () => void;
  readonly deltaInfoTitle?: string;
  readonly deltaInfo?: React.ReactNode;
  readonly columns?: readonly string[];
  readonly columnWidths?: readonly string[];
  readonly items: readonly ChartInspectorItem[];
  readonly projectedItems?: readonly ChartInspectorItem[];
}

function useChartInspector(inspectors: ReadonlyMap<string, ChartInspectorSelection>, initialKey?: string) {
  const [selectedKey, setSelectedKey] = useState<string | null>(initialKey ?? null);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const previousInitialKey = useRef(initialKey ?? null);
  useEffect(() => {
    const nextInitialKey = initialKey ?? null;
    setSelectedKey((current) => {
      if (previousInitialKey.current !== nextInitialKey) {
        previousInitialKey.current = nextInitialKey;
        return nextInitialKey;
      }

      return current && inspectors.has(current) ? current : nextInitialKey;
    });
  }, [initialKey, inspectors]);
  const selection = selectedKey ? inspectors.get(selectedKey) ?? null : null;
  const target = (nextKey: string) => {
    const nextSelection = inspectors.get(nextKey);
    return {
      role: "button",
      tabIndex: 0,
      className: "chart-hit chart-month-target",
      "aria-label": nextSelection
        ? `${nextSelection.month}: ${nextSelection.items.map((item) => `${item.label} ${item.value}`).join(", ")}`
        : nextKey,
      onPointerDown: (event: React.PointerEvent<SVGElement>) => {
        pointerStart.current = { x: event.clientX, y: event.clientY };
      },
      onPointerUp: (event: React.PointerEvent<SVGElement>) => {
        const start = pointerStart.current;
        pointerStart.current = null;
        if (!start) return;
        const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
        if (moved <= 8) setSelectedKey(nextKey);
      },
      onPointerCancel: () => {
        pointerStart.current = null;
      },
      onKeyDown: (event: React.KeyboardEvent<SVGElement>) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          setSelectedKey(nextKey);
        }
      },
    };
  };
  return { selection, selectedKey, target };
}

function MonthTarget({
  x,
  y,
  width,
  height,
  periodKey,
  active,
  target,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  periodKey: string;
  active: boolean;
  target: (periodKey: string) => React.SVGProps<SVGRectElement>;
}) {
  return (
    <rect
      {...target(periodKey)}
      className={`chart-hit chart-month-target${active ? " active" : ""}`}
      x={x}
      y={y}
      width={width}
      height={height}
      rx="5"
    />
  );
}

function StackedDateValue({
  date,
  duration,
  durationBold = true,
}: {
  readonly date: string;
  readonly duration?: string;
  readonly durationBold?: boolean;
}) {
  return (
    <span className="stacked-date-value" aria-label={[date, duration].filter(Boolean).join(", ")}>
      <strong>{date}</strong>
      {duration ? <span className={durationBold ? "is-bold" : undefined}>{duration}</span> : null}
    </span>
  );
}

interface StackedComparisonValueProps {
  readonly value: string;
  readonly comparison?: string;
}

function StackedComparisonValue({ value, comparison }: StackedComparisonValueProps) {
  return (
    <span className="stacked-comparison-value" title={comparison} aria-label={[value, comparison].filter(Boolean).join(", ")}>
      <span>{value}</span>
      {comparison ? <small>{comparison}</small> : null}
    </span>
  );
}

function ChartInspectorModeSwitch({ projected, onToggle }: {
  readonly projected: boolean
  readonly onToggle: () => void
}) {
  const t = i18n[useLanguage()]
  const ToggleIcon = projected ? ToggleRight : ToggleLeft
  const label = `${t.value} / ${t.estimatedForecast}`
  return (
    <button
      type="button"
      className="chart-inspector-mode-switch"
      role="switch"
      aria-label={label}
      aria-checked={projected}
      title={label}
      onClick={onToggle}
    >
      {projected ? t.estimatedForecast : t.value}
      <ToggleIcon size={16} aria-hidden="true" />
    </button>
  )
}

function ChartInspectorModeSlot({ actual, projected, showProjected }: {
  readonly actual: React.ReactNode
  readonly projected?: React.ReactNode
  readonly showProjected: boolean
}) {
  if (projected === undefined) return actual

  // The inactive value still sizes the cell, but stays out of the accessibility tree.
  return (
    <span className="chart-inspector-mode-slot">
      <span aria-hidden={showProjected || undefined}>{actual}</span>
      <span aria-hidden={!showProjected || undefined}>{projected}</span>
    </span>
  )
}

function ChartInspector({
  selection,
  hint,
  onDeltaInfo,
  projectionToggle = false,
}: {
  readonly selection: ChartInspectorSelection | null;
  readonly hint: string;
  readonly onDeltaInfo?: (title: string, body: React.ReactNode) => void;
  readonly projectionToggle?: boolean;
}) {
  const [preferProjected, setPreferProjected] = useState(false)
  if (!selection) return <div className="chart-inspector chart-inspector-empty">{hint}</div>;
  const projectedItems = projectionToggle ? selection.projectedItems : undefined
  const showProjected = preferProjected && projectedItems !== undefined
  const hasInfo = Boolean(selection.infoAction || (selection.deltaInfo && onDeltaInfo));
  const columns = selection.columns ?? [];
  return (
    <div className={`chart-inspector${hasInfo ? " has-delta-info" : ""}${projectionToggle ? " has-projection-switch" : ""}`}>
      <table className={`chart-inspector-table${columns.length <= 1 ? " is-two-column" : ""}${selection.responsiveComparison ? " has-responsive-comparison" : ""}`}>
        {selection.columnWidths ? (
          <colgroup>
            {selection.columnWidths.map((width, index) => <col style={{ width }} key={`${width}-${index}`} />)}
          </colgroup>
        ) : columns.length <= 1 ? (
          <colgroup>
            <col className="chart-inspector-label-column" />
            <col className="chart-inspector-value-column" />
          </colgroup>
        ) : null}
        {!selection.hideHeader ? (
          <thead>
            <tr>
              <th colSpan={columns.length ? 1 : 2}>
                <span className="chart-inspector-period">
                  <span>{selection.month}</span>
                  {selection.delta ? <em className={selection.deltaTone}>{selection.delta}</em> : null}
                </span>
                {hasInfo ? (
                  <button
                    type="button"
                    className="table-info-button chart-inspector-info"
                    aria-label={selection.infoLabel ?? "Delta details"}
                    onClick={() => {
                      if (selection.infoAction) {
                        selection.infoAction();
                        return;
                      }
                      if (selection.deltaInfo && onDeltaInfo) {
                        onDeltaInfo(selection.deltaInfoTitle ?? selection.month, selection.deltaInfo);
                      }
                    }}
                  >
                    <Info size={12} />
                  </button>
                ) : null}
              </th>
              {columns.map((column, index) => (
                <th scope="col" key={column} aria-label={index === 0 && projectedItems ? column : undefined}>
                  {index === 0 && projectedItems ? (
                    <ChartInspectorModeSwitch projected={showProjected} onToggle={() => setPreferProjected((value) => !value)} />
                  ) : column}
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {selection.items.map((actual, rowIndex) => {
            const projected = projectedItems?.[rowIndex]
            const item = showProjected && projected ? projected : actual
            const valueDelta = columns.length ? undefined : item.valueDelta
            return (
              <React.Fragment key={`${actual.label}-${actual.color}`}>
              <tr>
                <th scope="row" rowSpan={valueDelta ? 2 : undefined}>
                  <span className="chart-inspector-label">
                    <i style={{ background: item.color }} />
                    <span className={`chart-inspector-label-text${item.subLabel ? " has-sub-label" : ""}`}>
                      <ChartInspectorModeSlot actual={actual.label} projected={projected?.label} showProjected={showProjected} />
                      {item.subLabel ? <small>{item.subLabel}</small> : null}
                    </span>
                  </span>
                </th>
                {columns.length
                  ? columns.map((column, index) => (
                      <td key={column} title={item.cellTitles?.[index]} className={item.cellClassNames?.[index]}>
                        <ChartInspectorModeSlot
                          actual={actual.cells?.[index] ?? ""}
                          projected={projected ? projected.cells?.[index] ?? "" : undefined}
                          showProjected={showProjected}
                        />
                      </td>
                    ))
                  : <td>
                      <ChartInspectorModeSlot actual={actual.value} projected={projected?.value} showProjected={showProjected} />
                    </td>}
              </tr>
              {valueDelta ? <tr className="comparison-delta-row">
                <td className={valueDelta.tone} title={valueDelta.title} aria-label={`${valueDelta.title}: ${valueDelta.text}`}>{valueDelta.text}</td>
              </tr> : null}
              </React.Fragment>
            )
          })}
        </tbody>
        {selection.deltaInFooter && selection.delta ? (
          <tfoot>
            <tr>
              <th scope="row">{selection.deltaLabel ?? "Δ"}</th>
              <td colSpan={columns.length || 1} className={selection.deltaTone}>{selection.delta}</td>
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

function newestFirst(rows: readonly MonthRow[]) {
  return [...rows].reverse();
}

interface FixedChartAxisProps {
  readonly ticks: readonly number[];
  readonly topForValue: (value: number) => number;
  readonly currency?: Currency;
  readonly formatValue?: (value: number) => string;
}

function FixedChartAxis({ ticks, topForValue, currency, formatValue }: FixedChartAxisProps) {
  return (
    <div className="fixed-chart-axis" aria-hidden="true">
      {ticks.map((tick, index) => (
        <span key={`${tick}-${index}`} style={{ top: `${topForValue(tick)}%` }}>
          {formatValue ? formatValue(tick) : formatAxisValue(tick, currency)}
        </span>
      ))}
    </div>
  );
}

function EstimatedBarOutline({ x, y, width, height }: {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}) {
  if (height <= 0) return null

  return (
    <rect
      className="chart-estimate-outline"
      x={x}
      y={y}
      width={width}
      height={height}
      rx="3"
      pointerEvents="none"
      aria-hidden="true"
    />
  )
}

function EstimatedStackedBarOutline({
  x,
  base,
  width,
  dayHeight,
  nightHeight,
}: {
  readonly x: number
  readonly base: number
  readonly width: number
  readonly dayHeight: number
  readonly nightHeight: number
}) {
  const split = base - dayHeight
  return (
    <>
      <EstimatedBarOutline x={x} y={split - nightHeight} width={width} height={dayHeight + nightHeight} />
      {dayHeight > 0 && nightHeight > 0 ? (
        <line
          className="chart-estimate-outline"
          x1={x}
          x2={x + width}
          y1={split}
          y2={split}
          pointerEvents="none"
          aria-hidden="true"
        />
      ) : null}
    </>
  )
}

interface ProductionPaceEstimate {
  readonly produced: number
  readonly exported: number
}

function ProductionExportChart({
  rows,
  projection,
  launchDate,
  capacityKwp,
  projectionIssue,
  estimateAsOf,
  fixedBarDensity = false,
  onCapacityChange,
}: {
  readonly rows: readonly MonthRow[];
  readonly projection?: ProductionProjection | null;
  readonly launchDate?: Date;
  readonly capacityKwp?: number;
  readonly projectionIssue?: DataState["projectionIssue"];
  readonly estimateAsOf?: Date;
  readonly fixedBarDensity?: boolean;
  readonly onCapacityChange?: (capacity: string | undefined) => void;
}) {
  const lang = useLanguage();
  const t = i18n[lang];
  const isMobile = useMediaQuery("(max-width: 820px)");
  const displayRows = useMemo(() => (isMobile ? newestFirst(rows) : rows), [isMobile, rows]);
  const expectedByMonth = useMemo(
    () => new Map(displayRows.map((row) => [row.month, projectedProduction(row, projection, launchDate)])),
    [displayRows, launchDate, projection],
  );
  const estimatedByMonth = useMemo(() => {
    const estimates = new Map<string, ProductionPaceEstimate>();
    if (!estimateAsOf) return estimates;
    displayRows.forEach((row) => {
      const produced = monthlyPaceEstimate(row.production, row.date, estimateAsOf);
      const exported = monthlyPaceEstimate(exportTotal(row), row.date, estimateAsOf);
      if (produced !== undefined && exported !== undefined) estimates.set(row.month, { produced, exported });
    });
    return estimates;
  }, [displayRows, estimateAsOf]);
  const inspectors = useMemo(
    () =>
      new Map(
        displayRows.map((row) => {
          const expected = expectedByMonth.get(row.month);
          const expectedValue = expected ? formatChartEnergy(expected, "down", lang) : "—";
          const actualValue = formatChartEnergy(row.production, "down", lang);
          const actualPerformance =
            expected && Number.isFinite(expected) && expected > 0
              ? `${formatNumber((row.production / expected) * 100, 2, 2)}%`
              : "";
          const exported = exportTotal(row);
          const exportValue = formatChartEnergy(exported, "down", lang);
          const exportPerformance = row.production
            ? `${formatNumber((exported / row.production) * 100, 2, 2)}%`
            : "";
          const estimated = estimatedByMonth.get(row.month);
          const estimatedValue = estimated ? formatChartEnergy(estimated.produced, "up", lang) : "";
          const estimatedPerformance =
            estimated && expected && Number.isFinite(expected) && expected > 0
              ? `${formatNumber((estimated.produced / expected) * 100, 2, 2)}%`
              : "";
          const estimatedExportPerformance = estimated?.produced
            ? `${formatNumber((estimated.exported / estimated.produced) * 100, 2, 2)}%`
            : ""
          const metric = (label: string, value: string, performance: string, basis: string, color: string): ChartInspectorItem => {
            const comparison = performance ? `${performance} ${basis}` : undefined
            return {
              label,
              value: performance ? `${value} (${performance})` : value,
              cells: [<StackedComparisonValue value={value} comparison={comparison} />, performance],
              cellTitles: [undefined, comparison],
              color,
            }
          }
          const expectedItems: readonly ChartInspectorItem[] = expected || estimateAsOf
            ? [{ label: t.expected, value: expectedValue, cells: [expectedValue, ""], color: colors.blue }]
            : []
          return [
            row.month,
            {
              month: formatPeriodLabel(row, lang),
              responsiveComparison: true,
              columns: [t.value, t.performance],
              items: [
                ...expectedItems,
                metric(t.actual, actualValue, actualPerformance, t.ofExpected, colors.amber),
                metric(t.export, exportValue, exportPerformance, t.ofActual, colors.green),
              ],
              projectedItems: estimated !== undefined && sameMonth(row.date, new Date())
                ? [
                    ...expectedItems,
                    metric(t.estimatedForecast, estimatedValue, estimatedPerformance, t.ofExpected, colors.ink),
                    metric(t.export, formatChartEnergy(estimated.exported, "up", lang), estimatedExportPerformance, t.ofProjected, colors.green),
                  ]
                : undefined,
            },
          ];
        }),
      ),
    [displayRows, estimateAsOf, estimatedByMonth, expectedByMonth, lang, t.actual, t.estimatedForecast, t.export, t.expected, t.ofActual, t.ofExpected, t.ofProjected, t.performance, t.value],
  );
  const latestRow = rows.at(-1);
  const { selection, selectedKey, target } = useChartInspector(inspectors, latestRow?.month);
  const selectedRow = displayRows.find((row) => row.month === selectedKey);
  const selectedCapacity = selectedRow
    ? projectionCapacitySummary(selectedRow, projection, launchDate, capacityKwp, lang)
    : undefined;
  useEffect(() => onCapacityChange?.(selectedCapacity), [onCapacityChange, selectedCapacity]);
  const [chartScrollRef, chartViewportWidth] = useDesktopChartEndScroll(isMobile, fixedBarDensity, rows.length, rows[0]?.month, latestRow?.month);
  const height = 300;
  const pad = { left: 40, right: 18, top: 18, bottom: 42 };
  const dimensions = chartDimensionsForItemCount(displayRows.length, isMobile, fixedBarDensity, pad.left, 0, chartViewportWidth);
  const width = dimensions.width;
  const innerH = height - pad.top - pad.bottom;
  const expectedValues = displayRows
    .map((row) => expectedByMonth.get(row.month))
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0);
  const max = axisMax(displayRows.flatMap((row) => {
    const estimated = estimatedByMonth.get(row.month)
    return [row.production, exportTotal(row), expectedByMonth.get(row.month) ?? 0, estimated?.produced ?? 0, estimated?.exported ?? 0]
  }));
  const band = dimensions.band;
  const bar = PAIRED_CHART_BAR_WIDTH;
  const plotStart = dimensions.plotStart;
  const y = (value: number) => pad.top + innerH - (value / max) * innerH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((tick) => max * tick);
  const expectedPoints = displayRows
    .map((row, index) => {
      const expected = expectedByMonth.get(row.month);
      return expected ? `${plotStart + band * index + band / 2},${y(expected)}` : "";
    })
    .filter(Boolean)
    .join(" ");

  return (
    <>
      {projectionIssue === "invalid-history" ? <div className="notice projection-warning">{t.invalidPvHistory}</div> : null}
      <div className="fixed-axis-chart-wrap">
        <FixedChartAxis
          ticks={ticks}
          topForValue={(value) => ((y(value) - pad.top) / innerH) * 100}
          formatValue={shouldDisplayMwh(max) ? (value) => formatNumber(value / 1000, 2) : undefined}
        />
        <div className={chartScrollClassName(displayRows.length, fixedBarDensity)} ref={chartScrollRef}>
          <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" style={fixedBarDensity ? { width, maxWidth: "none" } : undefined}>
            <Grid width={width} height={height} pad={pad} max={max} />
          {displayRows.map((row, index) => {
            const x = plotStart + band * index + band / 2;
            const inspector = inspectors.get(row.month);
            const estimated = estimatedByMonth.get(row.month);
            return (
              <g key={row.month}>
                <rect
                  x={x - bar}
                  y={y(row.production)}
                  width={bar}
                  height={innerH - (y(row.production) - pad.top)}
                  rx="3"
                  fill={colors.amber}
                />
                <rect
                  x={x}
                  y={y(exportTotal(row))}
                  width={bar}
                  height={innerH - (y(exportTotal(row)) - pad.top)}
                  rx="3"
                  fill={colors.green}
                />
                {estimated ? (
                  <>
                    <EstimatedBarOutline
                      x={x - bar}
                      y={y(estimated.produced)}
                      width={bar}
                      height={pad.top + innerH - y(estimated.produced)}
                    />
                    <EstimatedBarOutline
                      x={x}
                      y={y(estimated.exported)}
                      width={bar}
                      height={pad.top + innerH - y(estimated.exported)}
                    />
                  </>
                ) : null}
                {inspector && (
                  <MonthTarget
                    x={x - band / 2}
                    y={pad.top}
                    width={band}
                    height={innerH}
                    periodKey={row.month}
                    active={selectedKey === row.month}
                    target={target}
                  />
                )}
                <text x={x} y={height - 14} textAnchor="middle">
                  {monthShort(row.month)}
                </text>
              </g>
            );
          })}
          {expectedValues.length > 0 && (
            <>
              <polyline
                points={expectedPoints}
                fill="none"
                stroke={colors.blue}
                strokeWidth="3"
                strokeDasharray="8 7"
                strokeLinejoin="round"
                pointerEvents="none"
              />
              {displayRows.map((row, index) => {
                const expected = expectedByMonth.get(row.month);
                if (!expected) return null;
                return (
                  <circle
                    key={`${row.month}-expected`}
                    cx={plotStart + band * index + band / 2}
                    cy={y(expected)}
                    r="4"
                    fill="var(--panel)"
                    stroke={colors.blue}
                    strokeWidth="2"
                    pointerEvents="none"
                  />
                );
              })}
            </>
          )}
          </svg>
        </div>
      </div>
      <ChartInspector selection={selection} hint={t.tapBar} projectionToggle={estimateAsOf !== undefined} />
    </>
  );
}

function projectionCapacitySummary(
  row: MonthRow,
  projection: ProductionProjection | null | undefined,
  launchDate: Date | undefined,
  fallbackCapacityKwp: number | undefined,
  lang: Lang,
) {
  const range = projectionCapacityRangeForRow(row, projection, launchDate, fallbackCapacityKwp);
  if (!range) return undefined;

  return range.startKwp !== range.endKwp
    ? `${formatKwp(range.startKwp, lang)} → ${formatKwp(range.endKwp, lang)}`
    : formatKwp(range.startKwp, lang);
}

interface FinanceRoiPoint {
  readonly row: MonthRow;
  readonly savings: number;
  readonly payment: number;
  readonly roiPct: number;
  readonly cumulative: number;
  readonly cumulativePct: number;
  readonly projected?: Pick<ForecastResult, "roi" | "income" | "consumptionCost">
}

interface FinanceInspectorValues {
  readonly savings: number
  readonly payment: number
  readonly consumption: number
  readonly roiPct: number
}

function financeInspectorItems({ savings, payment, consumption, roiPct }: FinanceInspectorValues, currency: Currency, lang: Lang) {
  const t = i18n[lang]
  const share = (amount: number) => savings ? `${formatNumber((amount / savings) * 100, 2, 2)}%` : ""
  const metric = (label: string, amount: number, performance: string, title: string, color: string): ChartInspectorItem => {
    const value = formatDisplayMoney(amount, currency, lang)
    return {
      label,
      value: performance ? `${value} (${performance})` : value,
      cells: [value, performance],
      cellTitles: [undefined, title],
      color,
    }
  }

  return [
    metric(t.savings, savings, pct(roiPct), t.monthlyRoiPerformanceTitle, colors.mint),
    metric(t.payment, payment, share(payment), t.monthlyPaymentPerformanceTitle, payment >= 0 ? colors.green : colors.rose),
    metric(t.consumption, consumption, share(consumption), t.monthlyConsumptionPerformanceTitle, colors.ink),
  ]
}

interface FinanceRoiChartProps {
  readonly rows: readonly MonthRow[];
  readonly currency: Currency;
  readonly forecast?: ForecastResult;
  readonly investmentByMonth: ReadonlyMap<string, number>;
  readonly onSelectionChange: (row: MonthRow | null) => void;
  readonly fixedBarDensity?: boolean;
}

function FinanceRoiChart({
  rows,
  currency,
  forecast,
  investmentByMonth,
  onSelectionChange,
  fixedBarDensity = false,
}: FinanceRoiChartProps) {
  const lang = useLanguage();
  const t = i18n[lang];
  const isMobile = useMediaQuery("(max-width: 820px)");
  const chronologicalRows = useMemo(
    () =>
      rows.reduce<FinanceRoiPoint[]>((items, row) => {
        const savings = moneyFromUah(row.electricitySavings, currency, row.usdRate);
        const payment = moneyFromUah(row.electricityPayment, currency, row.usdRate);
        const roi = rowRoiMoney(row, currency);
        const cumulative = (items.at(-1)?.cumulative ?? 0) + roi;
        const investment = investmentByMonth.get(row.month) ?? 0;
        const roiPct = investment > 0 ? (roi / investment) * 100 : 0;
        const cumulativePct = investment > 0 ? (cumulative / investment) * 100 : 0;
        const projected = forecast?.row.month === row.month ? forecast : undefined
        items.push({ row, savings, payment, roiPct, cumulative, cumulativePct, projected });
        return items;
      }, []),
    [currency, forecast, investmentByMonth, rows],
  );
  const displayRows = useMemo(() => (isMobile ? [...chronologicalRows].reverse() : chronologicalRows), [chronologicalRows, isMobile]);
  const inspectors = useMemo(
    () =>
      new Map(
        displayRows.map((item) => {
          const { projected } = item
          const investment = investmentByMonth.get(item.row.month) ?? 0
          return [
            item.row.month,
            {
              month: formatPeriodLabel(item.row, lang),
              columns: [t.value, t.performance],
              items: financeInspectorItems({
                savings: item.savings,
                payment: item.payment,
                consumption: item.savings - item.payment,
                roiPct: item.roiPct,
              }, currency, lang),
              projectedItems: projected ? financeInspectorItems({
                savings: projected.roi,
                payment: projected.income,
                consumption: projected.consumptionCost,
                roiPct: investment > 0 ? (projected.roi / investment) * 100 : 0,
              }, currency, lang) : undefined,
            },
          ];
        }),
      ),
    [currency, displayRows, investmentByMonth, lang, t.performance, t.value],
  );
  const latestRow = rows.at(-1);
  const { selection, selectedKey, target } = useChartInspector(inspectors, latestRow?.month);
  useEffect(() => {
    onSelectionChange(chronologicalRows.find((item) => item.row.month === selectedKey)?.row ?? latestRow ?? null);
  }, [chronologicalRows, latestRow, onSelectionChange, selectedKey]);
  const [chartScrollRef, chartViewportWidth] = useDesktopChartEndScroll(isMobile, fixedBarDensity, rows.length, rows[0]?.month, latestRow?.month);
  const height = 300;
  const pad = { left: 56, right: 40, top: 18, bottom: 42 };
  const dimensions = chartDimensionsForItemCount(displayRows.length, isMobile, fixedBarDensity, pad.left, pad.right, chartViewportWidth);
  const width = dimensions.width;
  const innerH = height - pad.top - pad.bottom;
  const moneyValues = displayRows.flatMap(({ savings, payment, projected }) => projected
    ? [savings, payment, projected.roi, projected.income]
    : [savings, payment]);
  const cumulativePct = displayRows.map((item) => item.cumulativePct);
  const moneyMinValue = Math.min(0, ...moneyValues);
  const moneyMaxValue = Math.max(0, ...moneyValues);
  const moneyMin = moneyMinValue < 0 ? -axisMax(moneyValues.filter((value) => value < 0).map(Math.abs)) : 0;
  const moneyMax = moneyMaxValue > 0 ? axisMax(moneyValues.filter((value) => value > 0)) : 1;
  const pctMinValue = Math.min(0, ...cumulativePct);
  const pctMaxValue = Math.max(0, ...cumulativePct);
  const pctMin = pctMinValue < 0 ? -axisMax(cumulativePct.filter((value) => value < 0).map(Math.abs)) : 0;
  const pctMax = pctMaxValue > 0 ? axisMax(cumulativePct.filter((value) => value > 0)) : 1;
  const band = dimensions.band;
  const bar = PAIRED_CHART_BAR_WIDTH;
  const plotStart = dimensions.plotStart;
  const moneyY = (value: number) => pad.top + ((moneyMax - value) / (moneyMax - moneyMin || 1)) * innerH;
  const zeroY = moneyY(0);
  const plotBottom = pad.top + innerH;
  const pctY = (value: number) => {
    if (value >= 0) return zeroY - (value / pctMax) * (zeroY - pad.top);
    return zeroY + (Math.abs(value) / Math.abs(pctMin)) * (plotBottom - zeroY);
  };
  const moneyTicks = axisTicksWithZero(moneyMin, moneyMax, innerH);
  const pctTicks = axisTicksWithZero(pctMin, pctMax, innerH);
  const points = cumulativePct
    .map((value, index) => `${plotStart + band * index + band / 2},${pctY(value)}`)
    .join(" ");

  return (
    <>
      <div className="finance-roi-chart-wrap">
        <div className="finance-roi-axis finance-roi-axis-money" aria-hidden="true">
          {moneyTicks.map((tick) => (
            <span key={tick} style={{ top: `${((moneyY(tick) - pad.top) / innerH) * 100}%` }}>
              {formatAxisValue(tick, currency)}
            </span>
          ))}
        </div>
        <div className={chartScrollClassName(displayRows.length, fixedBarDensity)} ref={chartScrollRef}>
          <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t.financeAndRoi} style={fixedBarDensity ? { width, maxWidth: "none" } : undefined}>
          <g className="grid">
            {moneyTicks.map((tick) => (
              <g key={tick}>
                <line x1={0} x2={width} y1={moneyY(tick)} y2={moneyY(tick)} />
              </g>
            ))}
          </g>
          <line x1={pad.left} x2={width - pad.right} y1={zeroY} y2={zeroY} stroke={colors.ink} strokeWidth="1.5" />
          {displayRows.map(({ row, savings, payment, projected }, index) => {
            const x = plotStart + band * index + band / 2;
            const inspector = inspectors.get(row.month);
            const savingsY = moneyY(savings);
            const paymentY = moneyY(payment);
            return (
              <g key={row.month}>
                <rect
                  x={x - bar}
                  y={Math.min(savingsY, zeroY)}
                  width={bar}
                  height={Math.abs(zeroY - savingsY)}
                  rx="2"
                  fill={colors.mint}
                />
                <rect
                  x={x}
                  y={Math.min(paymentY, zeroY)}
                  width={bar}
                  height={Math.abs(zeroY - paymentY)}
                  rx="2"
                  fill={payment >= 0 ? colors.green : colors.rose}
                />
                {projected ? ([[-bar, projected.roi], [0, projected.income]] as const).map(([offset, value]) => {
                  const projectedY = moneyY(value)
                  return (
                    <EstimatedBarOutline
                      key={offset}
                      x={x + offset}
                      y={Math.min(projectedY, zeroY)}
                      width={bar}
                      height={Math.abs(zeroY - projectedY)}
                    />
                  )
                }) : null}
                {inspector && (
                  <MonthTarget
                    x={x - band / 2}
                    y={pad.top}
                    width={band}
                    height={innerH}
                    periodKey={row.month}
                    active={selectedKey === row.month}
                    target={target}
                  />
                )}
                <text x={x} y={height - 14} textAnchor="middle">
                  {monthShort(row.month)}
                </text>
              </g>
            );
          })}
          <polyline
            points={points}
            fill="none"
            stroke={colors.ink}
            strokeWidth="3"
            strokeLinejoin="round"
            pointerEvents="none"
          />
          {displayRows.map(({ row, cumulativePct: value }, index) => (
            <circle
              key={`${row.month}-${value}`}
              cx={plotStart + band * index + band / 2}
              cy={pctY(value)}
              r="5"
              fill="var(--panel)"
              stroke={colors.ink}
              strokeWidth="2"
              pointerEvents="none"
            />
          ))}
          </svg>
        </div>
        <div className="finance-roi-axis finance-roi-axis-percent" aria-hidden="true">
          {pctTicks.map((tick) => (
            <span key={tick} style={{ top: `${((pctY(tick) - pad.top) / innerH) * 100}%` }}>
              {formatNumber(tick)}%
            </span>
          ))}
        </div>
      </div>
      <ChartInspector selection={selection} hint={t.tapBarOrDot} projectionToggle />
    </>
  );
}

interface MoneyChartProps {
  readonly rows: readonly MonthRow[];
  readonly currency: Currency;
  readonly investmentByPeriod?: ReadonlyMap<string, number>;
  readonly fixedBarDensity?: boolean;
}

function MoneyChart({
  rows,
  currency,
  investmentByPeriod,
  fixedBarDensity = false,
}: MoneyChartProps) {
  const lang = useLanguage();
  const t = i18n[lang];
  const isMobile = useMediaQuery("(max-width: 820px)");
  const displayRows = useMemo(() => (isMobile ? newestFirst(rows) : rows), [isMobile, rows]);
  const inspectors = useMemo(
    () =>
      new Map(
        displayRows.map((row) => {
          const electricityPayment = moneyFromUah(row.electricityPayment, currency, row.usdRate);
          const savings = moneyFromUah(row.electricitySavings, currency, row.usdRate);
          const savingsValue = formatDisplayMoney(savings, currency, lang);
          const investment = investmentByPeriod?.get(row.month) ?? 0;
          const savingsPerformance = investment > 0
            ? pct((rowRoiMoney(row, currency) / investment) * 100)
            : "";
          const paymentValue = formatDisplayMoney(electricityPayment, currency, lang);
          const paymentPerformance = savings
            ? `${formatNumber((electricityPayment / savings) * 100, 2, 2)}%`
            : "";
          const consumptionValue = formatDisplayMoney(savings - electricityPayment, currency, lang);
          const consumptionPerformance = savings
            ? `${formatNumber(((savings - electricityPayment) / savings) * 100, 2, 2)}%`
            : "";
          return [
            row.month,
            {
              month: formatPeriodLabel(row, lang),
              columns: [t.value, t.performance],
              items: [
                {
                  label: t.savings,
                  value: savingsPerformance ? `${savingsValue} (${savingsPerformance})` : savingsValue,
                  cells: [savingsValue, savingsPerformance],
                  cellTitles: [undefined, t.dailyRoiPerformanceTitle],
                  color: colors.mint,
                },
                {
                  label: t.payment,
                  value: paymentPerformance ? `${paymentValue} (${paymentPerformance})` : paymentValue,
                  cells: [paymentValue, paymentPerformance],
                  cellTitles: [undefined, t.dailyPaymentPerformanceTitle],
                  color: electricityPayment >= 0 ? colors.green : colors.rose,
                },
                {
                  label: t.consumption,
                  value: consumptionPerformance ? `${consumptionValue} (${consumptionPerformance})` : consumptionValue,
                  cells: [consumptionValue, consumptionPerformance],
                  cellTitles: [undefined, t.dailyConsumptionPerformanceTitle],
                  color: colors.ink,
                },
              ],
            },
          ];
        }),
      ),
    [
      currency,
      displayRows,
      investmentByPeriod,
      lang,
      t.consumption,
      t.dailyConsumptionPerformanceTitle,
      t.dailyPaymentPerformanceTitle,
      t.dailyRoiPerformanceTitle,
      t.payment,
      t.performance,
      t.savings,
      t.value,
    ],
  );
  const latestRow = rows.at(-1);
  const { selection, selectedKey, target } = useChartInspector(inspectors, latestRow?.month);
  const [chartScrollRef, chartViewportWidth] = useDesktopChartEndScroll(isMobile, fixedBarDensity, rows.length, rows[0]?.month, latestRow?.month);
  const height = 300;
  const pad = { left: 56, right: 18, top: 18, bottom: 42 };
  const dimensions = chartDimensionsForItemCount(displayRows.length, isMobile, fixedBarDensity, pad.left, 0, chartViewportWidth);
  const width = dimensions.width;
  const innerH = height - pad.top - pad.bottom;
  const values = displayRows.flatMap((row) => [
    moneyFromUah(row.electricityPayment, currency, row.usdRate),
    moneyFromUah(row.electricitySavings, currency, row.usdRate),
  ]);
  const minValue = Math.min(0, ...values);
  const maxValue = Math.max(0, ...values);
  const min = minValue < 0 ? -axisMax(values.filter((value) => value < 0).map(Math.abs)) : 0;
  const max = maxValue > 0 ? axisMax(values.filter((value) => value > 0)) : 1;
  const band = dimensions.band;
  const bar = PAIRED_CHART_BAR_WIDTH;
  const plotStart = dimensions.plotStart;
  const y = (value: number) => pad.top + ((max - value) / (max - min || 1)) * innerH;
  const zeroY = y(0);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((tick) => min + (max - min) * tick);

  return (
    <>
      <div className="fixed-axis-chart-wrap fixed-axis-chart-wrap-money">
        <FixedChartAxis
          ticks={ticks}
          topForValue={(value) => ((y(value) - pad.top) / innerH) * 100}
          currency={currency}
        />
        <div className={chartScrollClassName(displayRows.length, fixedBarDensity)} ref={chartScrollRef}>
          <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" style={fixedBarDensity ? { width, maxWidth: "none" } : undefined}>
            <g className="grid">
              {ticks.map((tick) => (
                <line key={tick} x1={0} x2={width} y1={y(tick)} y2={y(tick)} />
              ))}
            </g>
          <line x1={pad.left} x2={width - pad.right} y1={zeroY} y2={zeroY} stroke={colors.ink} strokeWidth="1.5" />
          {displayRows.map((row, index) => {
            const x = plotStart + band * index + band / 2;
            const electricityPayment = moneyFromUah(row.electricityPayment, currency, row.usdRate);
            const savings = moneyFromUah(row.electricitySavings, currency, row.usdRate);
            const savingsY = y(savings);
            const paymentY = y(electricityPayment);
            const inspector = inspectors.get(row.month);
            return (
              <g key={row.month}>
                <rect
                  x={x - bar}
                  y={Math.min(savingsY, zeroY)}
                  width={bar}
                  height={Math.abs(zeroY - savingsY)}
                  rx="3"
                  fill={colors.mint}
                />
                <rect
                  x={x}
                  y={Math.min(paymentY, zeroY)}
                  width={bar}
                  height={Math.abs(zeroY - paymentY)}
                  rx="3"
                  fill={electricityPayment >= 0 ? colors.green : colors.rose}
                />
                {inspector && (
                  <MonthTarget
                    x={x - band / 2}
                    y={pad.top}
                    width={band}
                    height={innerH}
                    periodKey={row.month}
                    active={selectedKey === row.month}
                    target={target}
                  />
                )}
                <text x={x} y={height - 14} textAnchor="middle">
                  {monthShort(row.month)}
                </text>
              </g>
            );
          })}
          </svg>
        </div>
      </div>
      <ChartInspector selection={selection} hint={t.tapBar} />
    </>
  );
}

interface EnergyMixValues {
  readonly energy: EnergyByZone
  readonly solar?: EnergyByZone
}

function energyMixSelections(
  rows: readonly MonthRow[],
  lang: Lang,
  valuesFor: (row: MonthRow) => EnergyMixValues,
  asOf?: Date,
  [dayColor, nightColor]: readonly [string, string] = [colors.blue, colors.indigo],
) {
  const t = i18n[lang]
  const format = (value: number) => formatChartEnergy(value, "up", lang)
  const inspectors = new Map<string, ChartInspectorSelection>()
  const estimatedByMonth = new Map<string, EnergyByZone>()
  const today = new Date()

  const itemsFor = (energy: EnergyByZone, solar?: EnergyByZone): readonly ChartInspectorItem[] => (
    (["day", "night", "total"] as const).map((zone) => ({
      label: t[zone],
      value: solar ? formatConsumptionWithSolar(energy[zone], energy[zone] - solar[zone], lang) : format(energy[zone]),
      cells: [format(energy[zone]), ...(solar ? [format(solar[zone])] : [])],
      color: zone === "day" ? dayColor : zone === "night" ? nightColor : colors.ink,
    }))
  )

  for (const row of rows) {
    const { energy, solar } = valuesFor(row)
    const projected = asOf ? monthlyPaceEstimateByZone(energy, row.date, asOf) : undefined
    const projectedSolar = projected && solar && asOf ? monthlyPaceEstimateByZone(solar, row.date, asOf) : undefined
    if (projected) estimatedByMonth.set(row.month, projected)

    inspectors.set(row.month, {
      month: formatPeriodLabel(row, lang),
      columns: solar ? [t.value, t.solarCoverage] : [t.value],
      items: itemsFor(energy, solar),
      projectedItems: projected && sameMonth(row.date, today) && (!solar || projectedSolar)
        ? itemsFor(projected, projectedSolar)
        : undefined,
    })
  }

  return { inspectors, estimatedByMonth }
}

function GridStatePanel({ days, bounds, period, onInfo, headerActions }: {
  readonly days: readonly GridHistoryDay[];
  readonly bounds: DateBounds;
  readonly period: "monthly" | "daily";
  readonly onInfo: (title: string, body: React.ReactNode) => void;
  readonly headerActions?: React.ReactNode;
}) {
  const lang = useLanguage();
  const t = i18n[lang];
  const monthly = period === "monthly";
  const isMobile = useMediaQuery("(max-width: 820px)");
  const { periods, total } = useMemo(() => gridPeriodTotals(days, calendarPeriods(bounds, period), monthly),
    [days, bounds, period, monthly]);
  const display = useMemo(() => isMobile ? [...periods].reverse() : periods, [isMobile, periods]);
  const latestKey = periods.at(-1)?.key;
  const { inspectors, totalSummary } = useMemo(() => {
    const asOf = Date.now();
    const label = (key: string) => monthly ? `${key.slice(5)}.${key.slice(0, 4)}` : formatDayLabel(new Date(`${key}T00:00:00`), lang);
    const inspector = (title: string, value: GridTotals | undefined, [from, to]: DateBounds): ChartInspectorSelection => {
      const shares = gridTimeShares(value, [from, to], period, asOf);
      return {
        month: title, columns: [t.value, t.gridTimeShare],
        items: [
          { label: t.gridOn, color: colors.green, value: formatGridDuration(value?.onMs, lang, "minute"), share: formatGridShare(shares?.on) },
          { label: t.gridOff, color: colors.rose, value: formatGridDuration(value?.offMs, lang, "minute"), share: formatGridShare(shares?.off) },
          { label: t.gridOutages, color: colors.ink, value: value?.outageCount ?? "—", share: "" },
        ].map(({ share, ...item }) => ({ ...item, cells: [item.value, share] })),
      };
    };
    return {
      inspectors: new Map(periods.map(({ key, totals }) => {
        const title = label(key);
        const infoLabel = `${t.gridOutages} · ${title}`;
        return [key, {
          ...inspector(title, totals, [key, key]), infoLabel,
          infoAction: totals ? () => onInfo(infoLabel, <GridOutageDetails days={days} period={key} asOf={asOf} lang={lang} />) : undefined,
        }];
      })),
      totalSummary: inspector(t.totals, total, bounds),
    };
  }, [bounds, days, lang, monthly, onInfo, period, periods, t, total]);
  const { selection, selectedKey, target } = useChartInspector(inspectors, latestKey);
  const [scrollRef, viewportWidth] = useDesktopChartEndScroll(isMobile, true, periods.length, periods[0]?.key, latestKey);
  const height = 300;
  const pad = { left: 40, right: 18, top: 18, bottom: 42 };
  const { width, band, plotStart } = chartDimensionsForItemCount(periods.length, isMobile, true, pad.left, 0, viewportWidth);
  const innerH = height - pad.top - pad.bottom;
  const base = pad.top + innerH;
  const max = Math.max(4, Math.ceil(periods.reduce((peak, { totals }) => totals
    ? Math.max(peak, (totals.onMs + totals.offMs) / HOUR_MS) : peak, 0) / 4) * 4);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((tick) => max * tick);
  const bar = STACKED_CHART_BAR_WIDTH;
  return (
    <ChartPanel className="dashboard-chart-grid" title={t.gridOutages} legend={[]} totalSummary={totalSummary} headerActions={headerActions}
      infoLabel={t.gridOutagesInfo}
      onInfo={() => onInfo(t.gridOutagesInfo, (
        <div className="info-stack">
          <p>{t.gridOutagesExternal}</p>
          <p>{t.gridOutagesInternal}</p>
          <p>{t.gridOutagesSource}</p>
        </div>
      ))}>
      <div className="fixed-axis-chart-wrap">
        <FixedChartAxis ticks={ticks} topForValue={(value) => 100 - (value / max) * 100} />
        <div className={chartScrollClassName(periods.length, true)} ref={scrollRef}>
          <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="group" aria-label={t.gridOutages} style={{ width, maxWidth: "none" }}>
            <Grid width={width} height={height} pad={pad} max={max} />
            {display.map(({ key, totals }, index) => {
              const x = plotStart + band * index;
              const on = (totals?.onMs ?? 0) / HOUR_MS / max * innerH;
              const off = (totals?.offMs ?? 0) / HOUR_MS / max * innerH;
              const left = x + (band - bar) / 2;
              return (
                <g key={key}>
                  {on > 0 && <rect x={left} y={base - on} width={bar} height={on} rx="3" fill={colors.green} />}
                  {off > 0 && <rect x={left} y={base - on - off} width={bar} height={off} rx="3" fill={colors.rose} />}
                  <MonthTarget x={x} y={pad.top} width={band} height={innerH} periodKey={key} active={selectedKey === key} target={target} />
                  <text x={x + band / 2} y={height - 14} textAnchor="middle">{monthly ? `${key.slice(5)}.${key.slice(2, 4)}` : key.slice(8)}</text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>
      <ChartInspector selection={selection} hint={total ? t.tapBar : t.gridNoData} />
    </ChartPanel>
  );
}

function ImportMixChart({
  rows,
  estimateAsOf,
  fixedBarDensity = false,
}: {
  readonly rows: readonly MonthRow[];
  readonly estimateAsOf?: Date;
  readonly fixedBarDensity?: boolean;
}) {
  const lang = useLanguage();
  const t = i18n[lang];
  const isMobile = useMediaQuery("(max-width: 820px)");
  const displayRows = useMemo(() => (isMobile ? newestFirst(rows) : rows), [isMobile, rows]);
  const { inspectors, estimatedByMonth } = useMemo(
    () => energyMixSelections(displayRows, lang, (row) => ({
      energy: { day: row.importDay, night: row.importNight, total: row.importTotal },
    }), estimateAsOf),
    [displayRows, estimateAsOf, lang],
  )
  const latestRow = rows.at(-1);
  const { selection, selectedKey, target } = useChartInspector(inspectors, latestRow?.month);
  const [chartScrollRef, chartViewportWidth] = useDesktopChartEndScroll(isMobile, fixedBarDensity, rows.length, rows[0]?.month, latestRow?.month);
  const height = 300;
  const pad = { left: 40, right: 18, top: 18, bottom: 42 };
  const dimensions = chartDimensionsForItemCount(displayRows.length, isMobile, fixedBarDensity, pad.left, 0, chartViewportWidth);
  const width = dimensions.width;
  const innerH = height - pad.top - pad.bottom;
  const max = axisMax(displayRows.flatMap((row) => [row.importTotal, estimatedByMonth.get(row.month)?.total ?? 0]));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((tick) => max * tick);
  const band = dimensions.band;
  const bar = STACKED_CHART_BAR_WIDTH;
  const plotStart = dimensions.plotStart;
  return (
    <>
      <div className="fixed-axis-chart-wrap">
        <FixedChartAxis
          ticks={ticks}
          topForValue={(value) => 100 - (value / max) * 100}
          formatValue={shouldDisplayMwh(max) ? (value) => formatNumber(value / 1000, 2) : undefined}
        />
        <div className={chartScrollClassName(displayRows.length, fixedBarDensity)} ref={chartScrollRef}>
          <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" style={fixedBarDensity ? { width, maxWidth: "none" } : undefined}>
            <Grid width={width} height={height} pad={pad} max={max} />
          {displayRows.map((row, index) => {
            const x = plotStart + band * index + band / 2 - bar / 2;
            const dayH = (row.importDay / max) * innerH;
            const nightH = (row.importNight / max) * innerH;
            const base = pad.top + innerH;
            const inspector = inspectors.get(row.month);
            const estimated = estimatedByMonth.get(row.month);
            return (
              <g key={row.month}>
                <rect
                  x={x}
                  y={base - dayH}
                  width={bar}
                  height={dayH}
                  rx="3"
                  fill={colors.blue}
                />
                <rect
                  x={x}
                  y={base - dayH - nightH}
                  width={bar}
                  height={nightH}
                  rx="3"
                  fill={colors.indigo}
                />
                {estimated ? (
                  <EstimatedStackedBarOutline
                    x={x}
                    base={base}
                    width={bar}
                    dayHeight={(estimated.day / max) * innerH}
                    nightHeight={(estimated.night / max) * innerH}
                  />
                ) : null}
                {inspector && (
                  <MonthTarget
                    x={x + bar / 2 - band / 2}
                    y={pad.top}
                    width={band}
                    height={innerH}
                    periodKey={row.month}
                    active={selectedKey === row.month}
                    target={target}
                  />
                )}
                <text x={x + bar / 2} y={height - 14} textAnchor="middle">
                  {monthShort(row.month)}
                </text>
              </g>
            );
          })}
          </svg>
        </div>
      </div>
      <ChartInspector selection={selection} hint={t.tapBar} projectionToggle={estimateAsOf !== undefined} />
    </>
  );
}

function ConsumptionMixChart({
  rows,
  estimateAsOf,
  fixedBarDensity = false,
}: {
  readonly rows: readonly MonthRow[];
  readonly estimateAsOf?: Date;
  readonly fixedBarDensity?: boolean;
}) {
  const lang = useLanguage();
  const t = i18n[lang];
  const isMobile = useMediaQuery("(max-width: 820px)");
  const displayRows = useMemo(() => (isMobile ? newestFirst(rows) : rows), [isMobile, rows]);
  const { inspectors, estimatedByMonth } = useMemo(
    () => energyMixSelections(displayRows, lang, (row) => ({
      energy: { day: row.consumedDay, night: row.consumedNight, total: row.consumedTotal },
      solar: {
        day: row.consumedDay - row.importDay,
        night: row.consumedNight - row.importNight,
        total: row.consumedTotal - row.importTotal,
      },
    }), estimateAsOf),
    [displayRows, estimateAsOf, lang],
  )
  const latestRow = rows.at(-1);
  const { selection, selectedKey, target } = useChartInspector(inspectors, latestRow?.month);
  const [chartScrollRef, chartViewportWidth] = useDesktopChartEndScroll(isMobile, fixedBarDensity, rows.length, rows[0]?.month, latestRow?.month);
  const height = 300;
  const pad = { left: 40, right: 18, top: 18, bottom: 42 };
  const dimensions = chartDimensionsForItemCount(displayRows.length, isMobile, fixedBarDensity, pad.left, 0, chartViewportWidth);
  const width = dimensions.width;
  const innerH = height - pad.top - pad.bottom;
  const max = axisMax(displayRows.flatMap((row) => [row.consumedTotal, estimatedByMonth.get(row.month)?.total ?? 0]));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((tick) => max * tick);
  const band = dimensions.band;
  const bar = STACKED_CHART_BAR_WIDTH;
  const plotStart = dimensions.plotStart;
  return (
    <>
      <div className="fixed-axis-chart-wrap">
        <FixedChartAxis
          ticks={ticks}
          topForValue={(value) => 100 - (value / max) * 100}
          formatValue={shouldDisplayMwh(max) ? (value) => formatNumber(value / 1000, 2) : undefined}
        />
        <div className={chartScrollClassName(displayRows.length, fixedBarDensity)} ref={chartScrollRef}>
          <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" style={fixedBarDensity ? { width, maxWidth: "none" } : undefined}>
            <Grid width={width} height={height} pad={pad} max={max} />
          {displayRows.map((row, index) => {
            const x = plotStart + band * index + band / 2 - bar / 2;
            const dayH = (row.consumedDay / max) * innerH;
            const nightH = (row.consumedNight / max) * innerH;
            const base = pad.top + innerH;
            const inspector = inspectors.get(row.month);
            const estimated = estimatedByMonth.get(row.month);
            return (
              <g key={row.month}>
                <rect
                  x={x}
                  y={base - dayH}
                  width={bar}
                  height={dayH}
                  rx="3"
                  fill={colors.blue}
                />
                <rect
                  x={x}
                  y={base - dayH - nightH}
                  width={bar}
                  height={nightH}
                  rx="3"
                  fill={colors.indigo}
                />
                {estimated ? (
                  <EstimatedStackedBarOutline
                    x={x}
                    base={base}
                    width={bar}
                    dayHeight={(estimated.day / max) * innerH}
                    nightHeight={(estimated.night / max) * innerH}
                  />
                ) : null}
                {inspector && (
                  <MonthTarget
                    x={x + bar / 2 - band / 2}
                    y={pad.top}
                    width={band}
                    height={innerH}
                    periodKey={row.month}
                    active={selectedKey === row.month}
                    target={target}
                  />
                )}
                <text x={x + bar / 2} y={height - 14} textAnchor="middle">
                  {monthShort(row.month)}
                </text>
              </g>
            );
          })}
          </svg>
        </div>
      </div>
      <ChartInspector selection={selection} hint={t.tapBar} projectionToggle={estimateAsOf !== undefined} />
    </>
  );
}

function LossesChartInfo({ lang }: { readonly lang: Lang }) {
  const t = i18n[lang];
  return (
    <div className="info-stack">
      <p>{t.lossesMathSource}</p>
      <section className="info-modal-section">
        <h3>{t.lossesMathFormula}</h3>
        <p>{t.lossesMathIn}</p>
        <p>{t.lossesMathOut}</p>
      </section>
      <p>{t.lossesInfo}</p>
    </div>
  );
}

function LossesMixChart({
  rows,
  estimateAsOf,
  fixedBarDensity = false,
}: {
  readonly rows: readonly MonthRow[];
  readonly estimateAsOf?: Date;
  readonly fixedBarDensity?: boolean;
}) {
  const lang = useLanguage();
  const t = i18n[lang];
  const isMobile = useMediaQuery("(max-width: 820px)");
  const displayRows = useMemo(() => (isMobile ? newestFirst(rows) : rows), [isMobile, rows]);
  const { inspectors, estimatedByMonth } = useMemo(
    () => energyMixSelections(displayRows, lang, (row) => ({
      energy: { day: row.lossesDay ?? 0, night: row.lossesNight ?? 0, total: lossesTotal(row) },
    }), estimateAsOf, [colors.orange, colors.rose]),
    [displayRows, estimateAsOf, lang],
  )
  const latestRow = rows.at(-1);
  const { selection, selectedKey, target } = useChartInspector(inspectors, latestRow?.month);
  const [chartScrollRef, chartViewportWidth] = useDesktopChartEndScroll(isMobile, fixedBarDensity, rows.length, rows[0]?.month, latestRow?.month);
  const height = 300;
  const pad = { left: 40, right: 18, top: 18, bottom: 42 };
  const dimensions = chartDimensionsForItemCount(displayRows.length, isMobile, fixedBarDensity, pad.left, 0, chartViewportWidth);
  const width = dimensions.width;
  const innerH = height - pad.top - pad.bottom;
  const max = axisMax(displayRows.flatMap((row) => [lossesTotal(row), estimatedByMonth.get(row.month)?.total ?? 0]));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((tick) => max * tick);
  const band = dimensions.band;
  const bar = STACKED_CHART_BAR_WIDTH;
  const plotStart = dimensions.plotStart;
  return (
    <>
      <div className="fixed-axis-chart-wrap">
        <FixedChartAxis
          ticks={ticks}
          topForValue={(value) => 100 - (value / max) * 100}
          formatValue={shouldDisplayMwh(max) ? (value) => formatNumber(value / 1000, 2) : undefined}
        />
        <div className={chartScrollClassName(displayRows.length, fixedBarDensity)} ref={chartScrollRef}>
          <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" style={fixedBarDensity ? { width, maxWidth: "none" } : undefined}>
            <Grid width={width} height={height} pad={pad} max={max} />
          {displayRows.map((row, index) => {
            const lossesDay = row.lossesDay ?? 0;
            const lossesNight = row.lossesNight ?? 0;
            const x = plotStart + band * index + band / 2 - bar / 2;
            const dayH = (lossesDay / max) * innerH;
            const nightH = (lossesNight / max) * innerH;
            const base = pad.top + innerH;
            const inspector = inspectors.get(row.month);
            const estimated = estimatedByMonth.get(row.month);
            return (
              <g key={row.month}>
                <rect
                  x={x}
                  y={base - dayH}
                  width={bar}
                  height={dayH}
                  rx="3"
                  fill={colors.orange}
                />
                <rect
                  x={x}
                  y={base - dayH - nightH}
                  width={bar}
                  height={nightH}
                  rx="3"
                  fill={colors.rose}
                />
                {estimated ? (
                  <EstimatedStackedBarOutline
                    x={x}
                    base={base}
                    width={bar}
                    dayHeight={(estimated.day / max) * innerH}
                    nightHeight={(estimated.night / max) * innerH}
                  />
                ) : null}
                {inspector && (
                  <MonthTarget
                    x={x + bar / 2 - band / 2}
                    y={pad.top}
                    width={band}
                    height={innerH}
                    periodKey={row.month}
                    active={selectedKey === row.month}
                    target={target}
                  />
                )}
                <text x={x + bar / 2} y={height - 14} textAnchor="middle">
                  {monthShort(row.month)}
                </text>
              </g>
            );
          })}
          </svg>
        </div>
      </div>
      <ChartInspector selection={selection} hint={t.tapBar} projectionToggle={estimateAsOf !== undefined} />
    </>
  );
}

function Grid({
  width,
  height,
  pad,
  max,
}: {
  width: number;
  height: number;
  pad: { left: number; right: number; top: number; bottom: number };
  max: number;
}) {
  const innerH = height - pad.top - pad.bottom;
  return (
    <g className="grid">
      {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
        const y = pad.top + innerH - tick * innerH;
        return (
          <g key={tick}>
            <line x1={0} x2={width} y1={y} y2={y} />
          </g>
        );
      })}
    </g>
  );
}

function DailyDashboard({
  rows,
  allRows,
  gridDays,
  gridBounds,
  onChartInfo,
  firstDay,
  secondDay,
  setFirstDay,
  setSecondDay,
  isCompareOpen,
  setCompareOpen,
  onRecordsOpen,
  isRecordsOpen,
  t,
  currency,
  lang,
  investmentByDay,
  selectedRangeRoiPercent,
  launchDate,
  capacityKwp,
  projection,
  projectionIssue,
  onUsdRateInfo,
  onImportPriceInfo,
  onNetPaymentHeaderInfo,
  onRoiInfo,
  onImportSplitInfo,
  onExportSplitInfo,
  onConsumedSplitInfo,
  onConsumedTotalsInfo,
  onLossesSplitInfo,
  onExportPriceInfo,
  onRoiValueInfo,
}: {
  readonly rows: readonly MonthRow[];
  readonly allRows: readonly MonthRow[];
  readonly gridDays: readonly GridHistoryDay[];
  readonly gridBounds: DateBounds;
  readonly onChartInfo: (title: string, body: React.ReactNode) => void;
  readonly firstDay: string;
  readonly secondDay: string;
  readonly setFirstDay: React.Dispatch<React.SetStateAction<string>>;
  readonly setSecondDay: React.Dispatch<React.SetStateAction<string>>;
  readonly isCompareOpen: boolean;
  readonly setCompareOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly onRecordsOpen: () => void;
  readonly isRecordsOpen: boolean;
  readonly t: Record<string, string>;
  readonly currency: Currency;
  readonly lang: Lang;
  readonly investmentByDay: ReadonlyMap<string, number>;
  readonly selectedRangeRoiPercent: number;
  readonly launchDate?: Date;
  readonly capacityKwp?: number;
  readonly projection?: ProductionProjection | null;
  readonly projectionIssue?: DataState["projectionIssue"];
  readonly onUsdRateInfo: () => void;
  readonly onImportPriceInfo: () => void;
  readonly onNetPaymentHeaderInfo: () => void;
  readonly onRoiInfo: () => void;
  readonly onImportSplitInfo: (row: MonthRow) => void;
  readonly onExportSplitInfo: (row: MonthRow) => void;
  readonly onConsumedSplitInfo: (row: MonthRow) => void;
  readonly onConsumedTotalsInfo: (rows: readonly MonthRow[]) => void;
  readonly onLossesSplitInfo: (row: MonthRow) => void;
  readonly onExportPriceInfo: (row: MonthRow) => void;
  readonly onRoiValueInfo: (row: MonthRow) => void;
}) {
  const [productionCapacity, setProductionCapacity] = useState<string>();
  const selectedRows = rows;
  const chartRows = selectedRows;
  const totals = useMemo(() => selectedRows.reduce(
    (sum, row) => ({
      production: sum.production + row.production,
      export: sum.export + exportTotal(row),
      consumedDay: sum.consumedDay + row.consumedDay,
      consumedNight: sum.consumedNight + row.consumedNight,
      importDay: sum.importDay + row.importDay,
      importNight: sum.importNight + row.importNight,
      lossesDay: sum.lossesDay + (row.lossesDay ?? 0),
      lossesNight: sum.lossesNight + (row.lossesNight ?? 0),
    }),
    {
      production: 0,
      export: 0,
      consumedDay: 0,
      consumedNight: 0,
      importDay: 0,
      importNight: 0,
      lossesDay: 0,
      lossesNight: 0,
    },
  ), [selectedRows]);
  const expectedProductionTotal = useMemo(() => {
    const values = selectedRows
      .map((row) => projectedProduction(row, projection, launchDate))
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return values.length ? values.reduce((sum, value) => sum + value, 0) : undefined;
  }, [launchDate, projection, selectedRows]);
  const paymentDisplay = useMemo(
    () => sumRowsFromUah(selectedRows, (row) => row.electricityPayment, currency),
    [currency, selectedRows],
  );
  const savingsDisplay = useMemo(
    () => sumRowsFromUah(selectedRows, (row) => row.electricitySavings, currency),
    [currency, selectedRows],
  );
  const gridPanel = <GridStatePanel days={gridDays} bounds={gridBounds} period="daily" onInfo={onChartInfo}
    headerActions={!allRows.length && gridDays.length > 0
      ? <RecordsButton lang={lang} onClick={onRecordsOpen} isOpen={isRecordsOpen} /> : undefined} />;
  if (!allRows.length) {
    if (gridDays.length) return gridPanel;
    return (
      <>
        <div className="notice">
          <strong>{t.noDailyData}</strong>
        </div>
        {gridPanel}
      </>
    );
  }

  return (
    <>
      <PeriodCompareModal
        period="daily"
        rows={allRows}
        firstValue={firstDay}
        secondValue={secondDay}
        setFirstValue={setFirstDay}
        setSecondValue={setSecondDay}
        isOpen={isCompareOpen}
        setOpen={setCompareOpen}
        t={t}
        currency={currency}
        lang={lang}
      />

      <div className="dashboard-charts">
      <section id="energy" className="chart-grid">
        <ChartPanel
          className="dashboard-chart-finance"
          title={t.finance}
          legend={[]}
          totalSummary={{
            month: t.totals,
            columns: [t.value, t.performance],
            items: [
              {
                label: t.savings,
                color: colors.mint,
                value: formatDisplayMoney(savingsDisplay, currency, lang),
                cells: [formatDisplayMoney(savingsDisplay, currency, lang), pct(selectedRangeRoiPercent)],
                cellTitles: [undefined, t.dailyRangeRoiPerformanceTitle],
                cellClassNames: [undefined, "finance-roi-highlight"],
              },
              {
                label: t.payment,
                color: colors.green,
                value: formatDisplayMoney(paymentDisplay, currency, lang),
                cells: [
                  formatDisplayMoney(paymentDisplay, currency, lang),
                  savingsDisplay
                    ? `${formatNumber((paymentDisplay / savingsDisplay) * 100, 2, 2)}%`
                    : "",
                ],
                cellTitles: [undefined, t.dailyRangePaymentPerformanceTitle],
              },
              {
                label: t.consumption,
                color: colors.ink,
                value: formatDisplayMoney(savingsDisplay - paymentDisplay, currency, lang),
                cells: [
                  formatDisplayMoney(savingsDisplay - paymentDisplay, currency, lang),
                  savingsDisplay
                    ? `${formatNumber(((savingsDisplay - paymentDisplay) / savingsDisplay) * 100, 2, 2)}%`
                    : "",
                ],
                cellTitles: [undefined, t.dailyRangeConsumptionPerformanceTitle],
              },
            ],
          }}
        >
          <MoneyChart rows={chartRows} currency={currency} investmentByPeriod={investmentByDay} fixedBarDensity />
        </ChartPanel>
        <ChartPanel
          className="dashboard-chart-production"
          title={t.production}
          titleMeta={productionCapacity}
          legend={[]}
          totalSummary={{
            month: t.totals,
            responsiveComparison: true,
            columns: [t.value, t.performance],
            items: [
              ...(expectedProductionTotal !== undefined
                ? [{
                    label: t.expected,
                    color: colors.blue,
                    value: formatChartEnergy(expectedProductionTotal, "down", lang),
                    cells: [formatChartEnergy(expectedProductionTotal, "down", lang), ""],
                  }]
                : []),
              {
                label: t.actual,
                color: colors.amber,
                value: formatChartEnergy(totals.production, "down", lang),
                cells: [
                  <StackedComparisonValue
                    value={formatChartEnergy(totals.production, "down", lang)}
                    comparison={expectedProductionTotal
                      ? `${formatNumber((totals.production / expectedProductionTotal) * 100, 2, 2)}% ${t.ofExpected}`
                      : undefined}
                  />,
                  expectedProductionTotal
                    ? `${formatNumber((totals.production / expectedProductionTotal) * 100, 2, 2)}%`
                    : "",
                ],
                cellTitles: [
                  undefined,
                  expectedProductionTotal
                    ? `${formatNumber((totals.production / expectedProductionTotal) * 100, 2, 2)}% ${t.ofExpected}`
                    : undefined,
                ],
              },
              {
                label: t.export,
                color: colors.green,
                value: formatChartEnergy(totals.export, "down", lang),
                cells: [
                  <StackedComparisonValue
                    value={formatChartEnergy(totals.export, "down", lang)}
                    comparison={totals.production
                      ? `${formatNumber((totals.export / totals.production) * 100, 2, 2)}% ${t.ofActual}`
                      : undefined}
                  />,
                  totals.production
                    ? `${formatNumber((totals.export / totals.production) * 100, 2, 2)}%`
                    : "",
                ],
                cellTitles: [
                  undefined,
                  totals.production
                    ? `${formatNumber((totals.export / totals.production) * 100, 2, 2)}% ${t.ofActual}`
                    : undefined,
                ],
              },
            ],
          }}
        >
          <ProductionExportChart
            rows={chartRows}
            projection={projection}
            launchDate={launchDate}
            capacityKwp={capacityKwp}
            projectionIssue={projectionIssue}
            fixedBarDensity
            onCapacityChange={setProductionCapacity}
          />
        </ChartPanel>
      </section>

      <section id="finance" className="chart-grid">
        <ChartPanel
          className="dashboard-chart-consumption"
          title={t.consumptionMix}
          legend={[]}
          totalSummary={{
            month: t.totals,
            columns: [t.value, t.solarCoverage],
            items: [
              { label: t.day, color: colors.blue, value: formatConsumptionWithSolar(totals.consumedDay, totals.importDay, lang), cells: [formatChartEnergy(totals.consumedDay, "up", lang), formatChartEnergy(totals.consumedDay - totals.importDay, "up", lang)] },
              { label: t.night, color: colors.indigo, value: formatConsumptionWithSolar(totals.consumedNight, totals.importNight, lang), cells: [formatChartEnergy(totals.consumedNight, "up", lang), formatChartEnergy(totals.consumedNight - totals.importNight, "up", lang)] },
              { label: t.total, color: colors.ink, value: formatConsumptionWithSolar(totals.consumedDay + totals.consumedNight, totals.importDay + totals.importNight, lang), cells: [formatChartEnergy(totals.consumedDay + totals.consumedNight, "up", lang), formatChartEnergy((totals.consumedDay + totals.consumedNight) - (totals.importDay + totals.importNight), "up", lang)] },
            ],
          }}
        >
          <ConsumptionMixChart rows={chartRows} fixedBarDensity />
        </ChartPanel>
        <ChartPanel
          className="dashboard-chart-import"
          title={t.import}
          legend={[]}
          totalSummary={{
            month: t.totals,
            columns: [t.value],
            items: [
              { label: t.day, color: colors.blue, value: formatChartEnergy(totals.importDay, "up", lang), cells: [formatChartEnergy(totals.importDay, "up", lang)] },
              { label: t.night, color: colors.indigo, value: formatChartEnergy(totals.importNight, "up", lang), cells: [formatChartEnergy(totals.importNight, "up", lang)] },
              { label: t.total, color: colors.ink, value: formatChartEnergy(totals.importDay + totals.importNight, "up", lang), cells: [formatChartEnergy(totals.importDay + totals.importNight, "up", lang)] },
            ],
          }}
        >
          <ImportMixChart rows={chartRows} fixedBarDensity />
        </ChartPanel>
        <ChartPanel
          className="dashboard-chart-losses"
          title={t.losses}
          legend={[]}
          infoLabel={t.lossesAbout}
          onInfo={() => onChartInfo(t.lossesAbout, <LossesChartInfo lang={lang} />)}
          totalSummary={{
            month: t.totals,
            columns: [t.value],
            items: [
              { label: t.day, color: colors.orange, value: formatChartEnergy(totals.lossesDay, "up", lang), cells: [formatChartEnergy(totals.lossesDay, "up", lang)] },
              { label: t.night, color: colors.rose, value: formatChartEnergy(totals.lossesNight, "up", lang), cells: [formatChartEnergy(totals.lossesNight, "up", lang)] },
              { label: t.total, color: colors.ink, value: formatChartEnergy(totals.lossesDay + totals.lossesNight, "up", lang), cells: [formatChartEnergy(totals.lossesDay + totals.lossesNight, "up", lang)] },
            ],
          }}
        >
          <LossesMixChart rows={chartRows} fixedBarDensity />
        </ChartPanel>
        {gridPanel}
      </section>
      </div>

      <section id="data" className="data-section">
        <div className="section-heading">
          <div>
            <h2>{formatDataRowCount(selectedRows.length, "daily", lang)}</h2>
          </div>
          <div className="data-section-actions">
            <PeriodCompareButton
              label={t.compare}
              isOpen={isCompareOpen}
              onClick={() => setCompareOpen(true)}
            />
            <RecordsButton lang={lang} onClick={onRecordsOpen} isOpen={isRecordsOpen} />
          </div>
        </div>
        <DataTable
          rows={selectedRows}
          period="daily"
          t={t}
          currency={currency}
          lang={lang}
          onUsdRateInfo={onUsdRateInfo}
          onImportPriceInfo={onImportPriceInfo}
          onNetPaymentHeaderInfo={onNetPaymentHeaderInfo}
          onRoiInfo={onRoiInfo}
          onImportSplitInfo={onImportSplitInfo}
          onExportSplitInfo={onExportSplitInfo}
          onConsumedSplitInfo={onConsumedSplitInfo}
          onConsumedTotalsInfo={onConsumedTotalsInfo}
          onLossesSplitInfo={onLossesSplitInfo}
          onExportPriceInfo={onExportPriceInfo}
          onRoiValueInfo={onRoiValueInfo}
        />
      </section>
    </>
  );
}

interface PeriodCompareModalProps {
  readonly period: "monthly" | "daily";
  readonly rows: readonly MonthRow[];
  readonly firstValue: string;
  readonly secondValue: string;
  readonly setFirstValue: React.Dispatch<React.SetStateAction<string>>;
  readonly setSecondValue: React.Dispatch<React.SetStateAction<string>>;
  readonly isOpen: boolean;
  readonly setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly t: Record<string, string>;
  readonly currency: Currency;
  readonly lang: Lang;
}

function PeriodCompareModal({
  period,
  rows,
  firstValue,
  secondValue,
  setFirstValue,
  setSecondValue,
  isOpen,
  setOpen,
  t,
  currency,
  lang,
}: PeriodCompareModalProps) {
  const keyForRow = period === "monthly" ? monthKey : dateKey;
  const firstAvailableValue = rows[0] ? keyForRow(rows[0].date) : "";
  const lastAvailableValue = rows.at(-1) ? keyForRow(rows.at(-1)!.date) : "";
  const first = rows.find((row) => keyForRow(row.date) === firstValue);
  const second = rows.find((row) => keyForRow(row.date) === secondValue);
  const title = period === "monthly" ? t.compareMonths : t.compareDays;
  const firstLabel = period === "monthly" ? t.firstMonth : t.firstDay;
  const secondLabel = period === "monthly" ? t.secondMonth : t.secondDay;
  if (!isOpen) return null;

  return (
    <InfoPopup title={title} closeLabel={t.close} onClose={() => setOpen(false)}>
        <div className="daily-compare-dates">
          <label className="daily-compare-date">
            <span>{firstLabel}</span>
            <input
              type={period === "monthly" ? "month" : "date"}
              value={firstValue}
              min={firstAvailableValue}
              max={lastAvailableValue}
              onChange={(event) => setFirstValue(event.target.value)}
            />
          </label>
          <label className="daily-compare-date">
            <span>{secondLabel}</span>
            <input
              type={period === "monthly" ? "month" : "date"}
              value={secondValue}
              min={firstAvailableValue}
              max={lastAvailableValue}
              onChange={(event) => setSecondValue(event.target.value)}
            />
          </label>
        </div>
        {first && second ? (
          <PeriodCompareTable first={first} second={second} period={period} t={t} currency={currency} lang={lang} />
        ) : null}
    </InfoPopup>
  );
}

interface PeriodCompareTableProps {
  readonly first: MonthRow;
  readonly second: MonthRow;
  readonly period: "monthly" | "daily";
  readonly t: Record<string, string>;
  readonly currency: Currency;
  readonly lang: Lang;
}

function PeriodCompareTable({
  first,
  second,
  period,
  t,
  currency,
  lang,
}: PeriodCompareTableProps) {
  const firstPayment = moneyFromUah(first.electricityPayment, currency, first.usdRate);
  const secondPayment = moneyFromUah(second.electricityPayment, currency, second.usdRate);
  const firstLosses = lossesTotal(first);
  const secondLosses = lossesTotal(second);
  const formatPeriodLabel = period === "monthly" ? formatMonthYear : formatDayLabel;
  const rows = [
    {
      label: t.production,
      first: formatKwh(first.production, lang),
      second: formatKwh(second.production, lang),
      delta: formatSignedKwh(second.production - first.production, lang),
      firstValue: first.production,
      secondValue: second.production,
      value: second.production - first.production,
      higherIsBetter: true,
    },
    {
      label: t.export,
      first: formatKwh(exportTotal(first), lang),
      second: formatKwh(exportTotal(second), lang),
      delta: formatSignedKwh(exportTotal(second) - exportTotal(first), lang),
      firstValue: exportTotal(first),
      secondValue: exportTotal(second),
      value: exportTotal(second) - exportTotal(first),
      higherIsBetter: true,
    },
    {
      label: t.import,
      first: formatKwh(first.importTotal, lang),
      second: formatKwh(second.importTotal, lang),
      delta: formatSignedKwh(second.importTotal - first.importTotal, lang),
      firstValue: first.importTotal,
      secondValue: second.importTotal,
      value: second.importTotal - first.importTotal,
      higherIsBetter: false,
    },
    {
      label: t.consumed,
      first: formatKwh(first.consumedTotal, lang),
      second: formatKwh(second.consumedTotal, lang),
      delta: formatSignedKwh(second.consumedTotal - first.consumedTotal, lang),
      firstValue: first.consumedTotal,
      secondValue: second.consumedTotal,
      value: second.consumedTotal - first.consumedTotal,
      higherIsBetter: false,
    },
    {
      label: t.losses,
      first: formatKwh(firstLosses, lang),
      second: formatKwh(secondLosses, lang),
      delta: formatSignedKwh(secondLosses - firstLosses, lang),
      firstValue: firstLosses,
      secondValue: secondLosses,
      value: secondLosses - firstLosses,
      higherIsBetter: false,
    },
    {
      label: t.netPayment,
      first: formatDisplayMoney(firstPayment, currency, lang),
      second: formatDisplayMoney(secondPayment, currency, lang),
      delta: formatSignedMoney(secondPayment - firstPayment, currency, lang),
      firstValue: firstPayment,
      secondValue: secondPayment,
      value: secondPayment - firstPayment,
      higherIsBetter: true,
    },
    {
      label: t.roi,
      first: formatDisplayMoney(rowRoiMoney(first, currency), currency, lang),
      second: formatDisplayMoney(rowRoiMoney(second, currency), currency, lang),
      delta: formatSignedMoney(rowRoiMoney(second, currency) - rowRoiMoney(first, currency), currency, lang),
      firstValue: rowRoiMoney(first, currency),
      secondValue: rowRoiMoney(second, currency),
      value: rowRoiMoney(second, currency) - rowRoiMoney(first, currency),
      higherIsBetter: true,
    },
  ];

  return (
    <div className="compare-cards">
      {rows.map((row) => {
        const tone =
          row.value === 0 ? "muted" : row.higherIsBetter ? (row.value > 0 ? "positive" : "negative") : row.value < 0 ? "positive" : "negative";
        const chartMax = Math.max(Math.abs(row.firstValue), Math.abs(row.secondValue), 1);
        const chartStyle = {
          "--first-level": `${chartLevel(row.firstValue, chartMax, 8)}%`,
          "--second-level": `${chartLevel(row.secondValue, chartMax, 8)}%`,
        } as React.CSSProperties;
        return (
          <article className="compare-card" key={row.label} style={chartStyle}>
            <div className="compare-card-chart" aria-hidden="true">
              <i />
              <i />
            </div>
            <div className="compare-card-head">
              <h3>{row.label}</h3>
              <b className={tone}>
                <span>Δ</span>
                {row.delta}
                {formatDeltaPct(row.value, row.firstValue)}
              </b>
            </div>
            <div className="compare-card-values">
              <span>
                <b>{row.first}</b>
                <small>{formatPeriodLabel(first.date, lang)}</small>
              </span>
              <span>
                <b>{row.second}</b>
                <small>{formatPeriodLabel(second.date, lang)}</small>
              </span>
            </div>
          </article>
        );
      })}
    </div>
  );
}

interface StickyDataTableLayout {
  readonly left: number;
  readonly width: number;
  readonly tableWidth: number;
  readonly scrollOverflow: number;
  readonly columnWidths: readonly number[];
  readonly headerHeight: number;
  readonly footerHeight: number;
  readonly footerBottom: number;
  readonly showHeader: boolean;
  readonly showFooter: boolean;
}

function useStickyDataTableRows(
  wrapRef: React.RefObject<HTMLDivElement | null>,
  tableRef: React.RefObject<HTMLTableElement | null>,
  /** The header has other cells when this changes. */
  hasFines: boolean,
) {
  const stickyHeaderRef = useRef<HTMLDivElement | null>(null);
  const stickyFooterRef = useRef<HTMLDivElement | null>(null);
  const [layout, setLayout] = useState<StickyDataTableLayout | null>(null);
  const usesNativeHorizontalSync = typeof CSS !== "undefined"
    && CSS.supports("animation-timeline: --data-table-horizontal")
    && CSS.supports("scroll-timeline-name: --data-table-horizontal")
    && CSS.supports("timeline-scope: --data-table-horizontal");

  const syncScrollLeft = (scrollLeft: number) => {
    const wrap = wrapRef.current;
    const stickyHeader = stickyHeaderRef.current;
    const stickyFooter = stickyFooterRef.current;
    if (wrap && wrap.scrollLeft !== scrollLeft) wrap.scrollLeft = scrollLeft;
    if (stickyHeader && stickyHeader.scrollLeft !== scrollLeft) stickyHeader.scrollLeft = scrollLeft;
    if (stickyFooter && stickyFooter.scrollLeft !== scrollLeft) stickyFooter.scrollLeft = scrollLeft;
  };

  React.useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const table = tableRef.current;
    if (!wrap || !table) return undefined;

    let frame = 0;
    const measure = () => {
      frame = 0;
      const rect = wrap.getBoundingClientRect();
      const tableRect = table.getBoundingClientRect();
      const headerCells = [...table.querySelectorAll<HTMLTableCellElement>("thead th")];
      const headerHeight = table.tHead?.getBoundingClientRect().height ?? 0;
      const footerHeight = table.tFoot?.getBoundingClientRect().height ?? 0;
      const mobileNav = document.querySelector<HTMLElement>(".mobile-bottom-nav");
      const footerBottom = mobileNav && getComputedStyle(mobileNav).display !== "none"
        ? mobileNav.getBoundingClientRect().height
        : 0;
      const viewportBottom = window.innerHeight - footerBottom;
      const next: StickyDataTableLayout = {
        left: rect.left + wrap.clientLeft,
        width: wrap.clientWidth,
        tableWidth: tableRect.width,
        scrollOverflow: Math.max(0, wrap.scrollWidth - wrap.clientWidth),
        columnWidths: headerCells.map((cell) => cell.getBoundingClientRect().width),
        headerHeight,
        footerHeight,
        footerBottom,
        showHeader: rect.top < 0 && rect.bottom > headerHeight,
        showFooter: rect.top < viewportBottom - footerHeight && rect.bottom > viewportBottom,
      };

      setLayout((previous) => {
        const sameColumns = previous?.columnWidths.length === next.columnWidths.length
          && previous.columnWidths.every((width, index) => Math.abs(width - next.columnWidths[index]) < 0.5);
        if (
          previous
          && Math.abs(previous.left - next.left) < 0.5
          && Math.abs(previous.width - next.width) < 0.5
          && Math.abs(previous.tableWidth - next.tableWidth) < 0.5
          && previous.scrollOverflow === next.scrollOverflow
          && Math.abs(previous.headerHeight - next.headerHeight) < 0.5
          && Math.abs(previous.footerHeight - next.footerHeight) < 0.5
          && Math.abs(previous.footerBottom - next.footerBottom) < 0.5
          && previous.showHeader === next.showHeader
          && previous.showFooter === next.showFooter
          && sameColumns
        ) return previous;
        return next;
      });
    };
    const queueMeasure = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(measure);
    };
    const syncFromTable = () => {
      syncScrollLeft(wrap.scrollLeft);
    };
    const resizeObserver = new ResizeObserver(queueMeasure);

    measure();
    resizeObserver.observe(wrap);
    resizeObserver.observe(table);
    // Columns can trade width while the table keeps its own.
    for (const cell of table.querySelectorAll("thead th")) resizeObserver.observe(cell);
    if (!usesNativeHorizontalSync) wrap.addEventListener("scroll", syncFromTable, { passive: true });
    window.addEventListener("scroll", queueMeasure, { passive: true });
    window.addEventListener("resize", queueMeasure, { passive: true });

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      if (!usesNativeHorizontalSync) wrap.removeEventListener("scroll", syncFromTable);
      window.removeEventListener("scroll", queueMeasure);
      window.removeEventListener("resize", queueMeasure);
    };
  }, [hasFines, tableRef, usesNativeHorizontalSync, wrapRef]);

  useEffect(() => {
    if (!usesNativeHorizontalSync) syncScrollLeft(wrapRef.current?.scrollLeft ?? 0);
  }, [layout, usesNativeHorizontalSync, wrapRef]);

  return {
    layout,
    stickyHeaderRef,
    stickyFooterRef,
  };
}

type TableSortColumn =
  | "date" | "production" | "export" | "import" | "consumed" | "losses" | "balance"
  | "exportPrice" | "importPrice" | "netPayment" | "fines" | "roi" | "usdRate";

interface TableSort {
  readonly column: TableSortColumn;
  readonly isDescending: boolean;
}

interface TableHeaderSort {
  /** Missing when another column sorts the table. */
  readonly direction?: "ascending" | "descending";
  readonly onSort: () => void;
}

function TableSortButton({ label, sort, tabIndex }: {
  readonly label: string;
  readonly sort: TableHeaderSort;
  readonly tabIndex?: number;
}) {
  return (
    <button type="button" className="table-sort-button" tabIndex={tabIndex} onClick={sort.onSort}>
      {label}
    </button>
  );
}

function DataTable({
  rows,
  period,
  t,
  currency,
  lang,
  onUsdRateInfo,
  onImportPriceInfo,
  onNetPaymentHeaderInfo,
  onRoiInfo,
  onImportSplitInfo,
  onExportSplitInfo,
  onConsumedSplitInfo,
  onConsumedTotalsInfo,
  onLossesSplitInfo,
  onExportPriceInfo,
  onRoiValueInfo,
  onUtilityMeterInfo,
  onDocumentsInfo,
  hasDocuments,
  finesByMonth,
  areFinesLoading = false,
  paidMonths,
  onFinesInfo,
  onFinesHeaderInfo,
  scenarioCells = new Map<string, ReadonlySet<TariffScenarioCell>>(),
  onWhatIfEdit,
}: {
  readonly rows: readonly MonthRow[];
  readonly period: "monthly" | "daily";
  readonly t: Record<string, string>;
  readonly currency: Currency;
  readonly lang: Lang;
  readonly onUsdRateInfo: () => void;
  readonly onImportPriceInfo: () => void;
  readonly onNetPaymentHeaderInfo: () => void;
  readonly onRoiInfo: () => void;
  readonly onImportSplitInfo: (row: MonthRow) => void;
  readonly onExportSplitInfo: (row: MonthRow) => void;
  readonly onConsumedSplitInfo: (row: MonthRow) => void;
  readonly onConsumedTotalsInfo: (rows: readonly MonthRow[]) => void;
  readonly onLossesSplitInfo: (row: MonthRow) => void;
  readonly onExportPriceInfo: (row: MonthRow) => void;
  readonly onRoiValueInfo: (row: MonthRow) => void;
  readonly onUtilityMeterInfo?: (row: MonthRow) => void;
  readonly onDocumentsInfo?: (row: MonthRow) => void;
  /** Months without documents or payments do not open the popup. */
  readonly hasDocuments?: (row: MonthRow) => boolean;
  /** Adds the Fines column. Missing when the payments are not available. */
  readonly finesByMonth?: ReadonlyMap<string, MonthFines>;
  /** Keeps the place of the Fines column until the payments arrive. */
  readonly areFinesLoading?: boolean;
  readonly paidMonths?: ReadonlySet<string>;
  readonly onFinesInfo?: (row: MonthRow) => void;
  readonly onFinesHeaderInfo?: () => void;
  readonly scenarioCells?: ReadonlyMap<string, ReadonlySet<TariffScenarioCell>>;
  readonly onWhatIfEdit?: (row: MonthRow) => void;
}) {
  const [sort, setSort] = useState<TableSort>({ column: "date", isDescending: true });
  const labels = tableColumnLabels(period, currency, lang);
  const hasFines = finesByMonth !== undefined || areFinesLoading;
  const totals = rows.reduce(
    (sum, row) => ({
      production: sum.production + row.production,
      export: sum.export + exportTotal(row),
      importTotal: sum.importTotal + row.importTotal,
      consumedTotal: sum.consumedTotal + row.consumedTotal,
      lossesTotal: sum.lossesTotal + lossesTotal(row),
      balance: sum.balance + row.balance,
      electricityPayment: sum.electricityPayment + moneyFromUah(row.electricityPayment, currency, row.usdRate),
      roi: sum.roi + rowRoiMoney(row, currency),
    }),
    {
      production: 0,
      export: 0,
      importTotal: 0,
      consumedTotal: 0,
      lossesTotal: 0,
      balance: 0,
      electricityPayment: 0,
      roi: 0,
    },
  );
  const finesMoney = (row: MonthRow) =>
    moneyFromUah((finesByMonth?.get(monthKey(row.date))?.totalKop ?? 0) / 100, currency, row.usdRate);
  const sortValues: Record<TableSortColumn, (row: MonthRow) => number | undefined> = {
    date: (row) => row.date.getTime(),
    production: (row) => row.production,
    export: exportTotal,
    import: (row) => row.importTotal,
    consumed: (row) => row.consumedTotal,
    losses: lossesTotal,
    balance: (row) => row.balance,
    exportPrice: (row) => moneyFromUah(netExportPrice(row), currency, row.usdRate),
    importPrice: (row) => moneyFromUah(row.importPriceDay, currency, row.usdRate),
    netPayment: (row) => moneyFromUah(row.electricityPayment, currency, row.usdRate),
    fines: (row) => finesByMonth?.get(monthKey(row.date))?.daysLate ? finesMoney(row) : undefined,
    roi: (row) => rowRoiMoney(row, currency),
    usdRate: (row) => row.usdRate,
  };
  const sortedRows = sortRows(rows, sortValues[sort.column], sort.isDescending);
  const sortable = (column: TableSortColumn): TableHeaderSort => ({
    direction: sort.column === column ? (sort.isDescending ? "descending" : "ascending") : undefined,
    onSort: () => setSort((current) => ({ column, isDescending: current.column !== column || !current.isDescending })),
  });
  const totalFines = rows.reduce((sum, row) => sum + finesMoney(row), 0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const {
    layout: stickyLayout,
    stickyHeaderRef,
    stickyFooterRef,
  } = useStickyDataTableRows(wrapRef, tableRef, hasFines);
  const tableClassName = period === "monthly" ? "monthly-data-table" : undefined;
  const stickyScrollOverflow = stickyLayout?.scrollOverflow ?? 0;
  const renderHeaderRow = () => (
    <tr>
      <Th label={labels.date} sort={sortable("date")} />
      <Th label={labels.production} sort={sortable("production")} />
      <Th label={labels.export} sort={sortable("export")} />
      <Th label={labels.import} sort={sortable("import")} />
      <Th label={labels.consumed} sort={sortable("consumed")} />
      <Th label={labels.losses} sort={sortable("losses")} />
      <Th label={labels.balance} sort={sortable("balance")} />
      <Th label={labels.exportPrice} sort={sortable("exportPrice")} />
      <Th label={labels.importPrice} sort={sortable("importPrice")} infoLabel={t.import} onInfo={onImportPriceInfo} />
      <Th label={labels.netPayment} sort={sortable("netPayment")} infoLabel={t.netPayment} onInfo={onNetPaymentHeaderInfo} />
      {hasFines ? <Th label={labels.fines} sort={sortable("fines")} infoLabel={paymentCopy(lang).fines} onInfo={onFinesHeaderInfo} /> : null}
      <Th label={labels.roi} sort={sortable("roi")} infoLabel={t.roi} onInfo={onRoiInfo} />
      <Th label={labels.usdRate} sort={sortable("usdRate")} infoLabel="USD/UAH" onInfo={onUsdRateInfo} />
    </tr>
  );
  const renderFooterRow = () => (
    <tr>
      <th>{t.total}</th>
      <td>{formatNumber(totals.production, 2, 2)}</td>
      <td>{formatNumber(totals.export, 2, 2)}</td>
      <td>{formatNumber(totals.importTotal, 2, 2)}</td>
      <td>
        <TableValueInfo value={formatNumber(totals.consumedTotal, 2, 2)} label={t.consumed} onInfo={() => onConsumedTotalsInfo(rows)} />
      </td>
      <td>{formatNumber(totals.lossesTotal, 2, 2)}</td>
      <td className={totals.balance < 0 ? "positive" : totals.balance > 0 ? "negative" : "muted"}>
        {formatNumber(totals.balance, 2, 2)}
      </td>
      <td className="muted">-</td>
      <td className="muted">-</td>
      <td className={totals.electricityPayment >= 0 ? "positive" : "negative"}>
        {formatTableMoney(totals.electricityPayment, currency, lang)}
      </td>
      {hasFines ? <td>{finesByMonth ? formatTableMoney(totalFines, currency, lang) : <TableTextSkeleton text="0,000.00" />}</td> : null}
      <td className="positive">{formatTableMoney(totals.roi, currency, lang)}</td>
      <td className="muted">-</td>
    </tr>
  );
  const renderStickyColgroup = () => (
    <colgroup>
      {stickyLayout?.columnWidths.map((width, index) => (
        <col key={index} style={{ width }} />
      ))}
    </colgroup>
  );
  return (
    <>
    <div className={`table-wrap data-table-scroll-source data-table-scroll-source-${period}`} ref={wrapRef}>
      <table className={tableClassName} ref={tableRef}>
        <thead>
          {renderHeaderRow()}
        </thead>
        <tbody>
          {sortedRows.map((row) => {
            const scenarioKey = monthKey(row.date);
            const changedCells = scenarioCells.get(scenarioKey);
            const exportPriceValue = hasSplitExportPrice(row)
              ? `${formatTableMoney(moneyFromUah(netExportPrice(row), currency, row.usdRate), currency, lang)} / ${formatTableMoney(moneyFromUah(netExportNightPrice(row), currency, row.usdRate), currency, lang)}`
              : formatTableMoney(moneyFromUah(netExportPrice(row), currency, row.usdRate), currency, lang);
            const importPriceValue = `${formatTableMoney(moneyFromUah(row.importPriceDay, currency, row.usdRate), currency, lang)} / ${formatTableMoney(moneyFromUah(row.importPriceNight, currency, row.usdRate), currency, lang)}`;

            return (
            <tr key={row.month}>
              <th
                className={period === "monthly" && onDocumentsInfo && hasDocuments?.(row)
                  ? `month-documents-cell${row.receipt ? " has-document" : ""}`
                  : undefined}
              >
                {period === "monthly" ? (
                  <MonthTableCell
                    row={row}
                    t={t}
                    onDocumentsInfo={hasDocuments?.(row) ? onDocumentsInfo : undefined}
                    onUtilityMeterInfo={onUtilityMeterInfo}
                  />
                ) : formatDayLabel(row.date, lang)}
              </th>
              <td>{formatNumber(row.production, 2, 2)}</td>
              <td>
                <TableValueInfo value={formatNumber(exportTotal(row), 2, 2)} label={t.export} onInfo={() => onExportSplitInfo(row)} />
              </td>
              <td>
                <TableValueInfo value={formatNumber(row.importTotal, 2, 2)} label={t.import} onInfo={() => onImportSplitInfo(row)} />
              </td>
              <td>
                <TableValueInfo value={formatNumber(row.consumedTotal, 2, 2)} label={t.consumed} onInfo={() => onConsumedSplitInfo(row)} />
              </td>
              <td>
                <TableValueInfo value={formatNumber(lossesTotal(row), 2, 2)} label={t.losses} onInfo={() => onLossesSplitInfo(row)} />
              </td>
              <td className={row.balance < 0 ? "positive" : row.balance > 0 ? "negative" : "muted"}>
                {formatNumber(row.balance, 2, 2)}
              </td>
              <td className={`what-if-price-cell${changedCells?.has("export") ? " has-scenario" : ""}`}>
                <TableValueInfo
                  value={onWhatIfEdit ? (
                    <TariffPriceEditButton value={exportPriceValue} label={`${t.whatIf}: ${t.whatIfNetExport}`} onClick={() => onWhatIfEdit(row)} />
                  ) : exportPriceValue}
                  label={t.exportPrice}
                  onInfo={() => onExportPriceInfo(row)}
                />
              </td>
              <td className={`what-if-price-cell${changedCells?.has("import") ? " has-scenario" : ""}`}>
                {onWhatIfEdit ? (
                  <TariffPriceEditButton value={importPriceValue} label={`${t.whatIf}: ${t.importPrices}`} onClick={() => onWhatIfEdit(row)} />
                ) : importPriceValue}
              </td>
              <td className={row.electricityPayment >= 0 ? "positive" : "negative"}>
                {paidMonths?.has(scenarioKey) ? <PaidMark lang={lang} /> : null}
                {formatTableMoney(moneyFromUah(row.electricityPayment, currency, row.usdRate), currency, lang)}
              </td>
              {finesByMonth ? (
                finesByMonth.get(scenarioKey)?.daysLate && onFinesInfo ? (
                  <td>
                    <TableValueInfo
                      value={formatTableMoney(finesMoney(row), currency, lang)}
                      label={paymentCopy(lang).fines}
                      onInfo={() => onFinesInfo(row)}
                    />
                  </td>
                ) : <td className="muted">-</td>
              ) : areFinesLoading ? <td><TableTextSkeleton text="000.00" /></td> : null}
              <td className="positive">
                <TableValueInfo
                  value={formatTableMoney(rowRoiMoney(row, currency), currency, lang)}
                  label={t.roi}
                  onInfo={() => onRoiValueInfo(row)}
                />
              </td>
              <td className={`what-if-price-cell${changedCells?.has("usdRate") ? " has-scenario" : ""}`}>
                {onWhatIfEdit ? (
                  <TariffPriceEditButton
                    value={formatNumber(row.usdRate, 2, 2)}
                    label={`${t.whatIf}: ${t.whatIfUsdRate}`}
                    onClick={() => onWhatIfEdit(row)}
                  />
                ) : formatNumber(row.usdRate, 2, 2)}
              </td>
            </tr>
            );
          })}
        </tbody>
        <tfoot>
          {renderFooterRow()}
        </tfoot>
      </table>
    </div>
    {stickyLayout?.showHeader ? createPortal(
      <div
        className={`sticky-data-table-row sticky-data-table-${period}-view sticky-data-table-header`}
        style={{
          left: stickyLayout.left,
          width: stickyLayout.width,
          height: stickyLayout.headerHeight,
          "--sticky-data-table-overflow": `${stickyScrollOverflow}px`,
        } as React.CSSProperties}
      >
        <div
          className="sticky-data-table-scroll"
          ref={stickyHeaderRef}
        >
          <table
            className={tableClassName}
            style={{ width: stickyLayout.tableWidth, minWidth: stickyLayout.tableWidth }}
          >
            {renderStickyColgroup()}
            <thead>{renderHeaderRow()}</thead>
          </table>
        </div>
        <div
          aria-hidden="true"
          className="sticky-data-table-frozen-cell sticky-data-table-frozen-header"
          data-sort={sortable("date").direction}
          style={{ width: stickyLayout.columnWidths[0] ?? 0 }}
        >
          <TableSortButton label={labels.date} sort={sortable("date")} tabIndex={-1} />
        </div>
      </div>,
      document.body,
    ) : null}
    {stickyLayout?.showFooter ? createPortal(
      <div
        className={`sticky-data-table-row sticky-data-table-${period}-view sticky-data-table-footer`}
        style={{
          left: stickyLayout.left,
          width: stickyLayout.width,
          height: stickyLayout.footerHeight,
          bottom: stickyLayout.footerBottom,
          "--sticky-data-table-overflow": `${stickyScrollOverflow}px`,
        } as React.CSSProperties}
      >
        <div
          className="sticky-data-table-scroll"
          ref={stickyFooterRef}
        >
          <table
            className={tableClassName}
            style={{ width: stickyLayout.tableWidth, minWidth: stickyLayout.tableWidth }}
          >
            {renderStickyColgroup()}
            <tfoot>{renderFooterRow()}</tfoot>
          </table>
        </div>
        <div
          aria-hidden="true"
          className="sticky-data-table-frozen-cell sticky-data-table-frozen-footer"
          style={{ width: stickyLayout.columnWidths[0] ?? 0 }}
        >
          {t.total}
        </div>
      </div>,
      document.body,
    ) : null}
    </>
  );
}

function TableValueInfo({
  value,
  label,
  onInfo,
}: {
  readonly value: React.ReactNode;
  readonly label: string;
  readonly onInfo: () => void;
}) {
  return (
    <span className="table-value-info">
      {value}
      <button type="button" className="table-info-button" aria-label={label} onClick={onInfo}>
        <Info size={14} />
      </button>
    </span>
  );
}

function TariffPriceEditButton({
  value,
  label,
  onClick,
}: {
  readonly value: string;
  readonly label: string;
  readonly onClick: () => void;
}) {
  return (
    <button type="button" className="tariff-price-edit-button" onClick={onClick} aria-label={label}>
      {value}
    </button>
  );
}

function TariffWhatIfModal({
  row,
  scenario,
  t,
  lang,
  currency,
  onApply,
  onReset,
  onClose,
}: {
  readonly row: MonthRow;
  readonly scenario?: MonthTariffScenario;
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly currency: Currency;
  readonly onApply: (scenario: MonthTariffScenario) => void;
  readonly onReset: () => void;
  readonly onClose: () => void;
}) {
  const originalNetExport = netExportPrice(row);
  const current = scenario ?? {
    netExportDayUahPerKwh: originalNetExport,
    importDayUahPerKwh: row.importPriceDay,
    importNightUahPerKwh: row.importPriceNight,
    usdRate: row.usdRate,
  };
  const [netExportDay, setNetExportDay] = useState(() => editableTariffPrice(current.netExportDayUahPerKwh, currency, current.usdRate));
  const [importDay, setImportDay] = useState(() => editableTariffPrice(current.importDayUahPerKwh, currency, current.usdRate));
  const [importNight, setImportNight] = useState(() => editableTariffPrice(current.importNightUahPerKwh, currency, current.usdRate));
  const [usdRate, setUsdRate] = useState(() => String(Number(current.usdRate.toFixed(4))));
  const [netExportTouched, setNetExportTouched] = useState(false);
  const [importDayTouched, setImportDayTouched] = useState(false);
  const [importNightTouched, setImportNightTouched] = useState(false);
  const parsedNetExportDay = parseTariffPrice(netExportDay);
  const parsedImportDay = parseTariffPrice(importDay);
  const parsedImportNight = parseTariffPrice(importNight);
  const parsedUsdRate = parseUsdRate(usdRate);
  const exportAvailable = originalNetExport > 0;
  const isValid = parsedUsdRate !== undefined
    && (!exportAvailable || parsedNetExportDay !== undefined)
    && parsedImportDay !== undefined
    && parsedImportNight !== undefined;
  const unit = `${currencyUnit(currency)}/${energyUnit(lang)}`;
  const originalValue = (value: number) => `${formatUahMoney(value, currency, lang, row.usdRate)} / ${energyUnit(lang)}`;

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isValid || parsedImportDay === undefined || parsedImportNight === undefined || parsedUsdRate === undefined) return;

    onApply({
      netExportDayUahPerKwh: exportAvailable && parsedNetExportDay !== undefined && netExportTouched
        ? moneyToUah(parsedNetExportDay, currency, parsedUsdRate)
        : current.netExportDayUahPerKwh,
      importDayUahPerKwh: importDayTouched
        ? moneyToUah(parsedImportDay, currency, parsedUsdRate)
        : current.importDayUahPerKwh,
      importNightUahPerKwh: importNightTouched
        ? moneyToUah(parsedImportNight, currency, parsedUsdRate)
        : current.importNightUahPerKwh,
      usdRate: parsedUsdRate,
    });
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="info-modal modal-card what-if-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="what-if-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="section-heading modal-heading">
          <div><h2 id="what-if-modal-title">{t.whatIf} · {row.month}</h2></div>
          <button type="button" className="icon-button info-modal-close-top" onClick={onClose} aria-label={t.close}>
            <X size={18} />
          </button>
        </div>
        <form className="what-if-form" onSubmit={submit}>
          <div className="what-if-fields">
            <TariffWhatIfField
              label={t.whatIfNetExport}
              unit={unit}
              originalLabel={t.original}
              original={originalValue(originalNetExport)}
              value={netExportDay}
              disabled={!exportAvailable}
              invalid={exportAvailable && parsedNetExportDay === undefined}
              unavailable={exportAvailable ? undefined : t.whatIfUnavailable}
              onChange={(value) => {
                setNetExportTouched(true);
                setNetExportDay(value);
              }}
            />
            <TariffWhatIfField
              label={t.whatIfImportDay}
              unit={unit}
              originalLabel={t.original}
              original={originalValue(row.importPriceDay)}
              value={importDay}
              invalid={parsedImportDay === undefined}
              onChange={(value) => {
                setImportDayTouched(true);
                setImportDay(value);
              }}
            />
            <TariffWhatIfField
              label={t.whatIfImportNight}
              unit={unit}
              originalLabel={t.original}
              original={originalValue(row.importPriceNight)}
              value={importNight}
              invalid={parsedImportNight === undefined}
              onChange={(value) => {
                setImportNightTouched(true);
                setImportNight(value);
              }}
            />
            <TariffWhatIfField
              label={t.whatIfUsdRate}
              unit="USD/UAH"
              originalLabel={t.original}
              original={formatNumber(row.usdRate, 4, 2)}
              value={usdRate}
              invalid={parsedUsdRate === undefined}
              onChange={setUsdRate}
            />
          </div>
          <div className="what-if-actions">
            {scenario ? (
              <button type="button" className="ghost-button" onClick={onReset}>
                <RotateCcw size={16} />
                <span>{t.reset}</span>
              </button>
            ) : <span />}
            <button type="submit" className="primary-button" disabled={!isValid}>{t.apply}</button>
          </div>
        </form>
      </section>
    </div>
  );
}

function TariffWhatIfField({
  label,
  unit,
  originalLabel,
  original,
  value,
  disabled = false,
  invalid,
  unavailable,
  onChange,
}: {
  readonly label: string;
  readonly unit: string;
  readonly originalLabel: string;
  readonly original: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly invalid: boolean;
  readonly unavailable?: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <label className={`what-if-field${invalid ? " is-invalid" : ""}`}>
      <span className="what-if-field-heading">
        <strong>{label}</strong>
        <small>{originalLabel}: {original}</small>
      </span>
      <span className="what-if-input-wrap">
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          disabled={disabled}
          aria-invalid={invalid}
          onChange={(event) => onChange(event.target.value)}
        />
        <span>{unit}</span>
      </span>
      {unavailable ? <small className="what-if-unavailable">{unavailable}</small> : null}
    </label>
  );
}

function editableTariffPrice(valueUah: number, currency: Currency, usdRate: number) {
  const value = moneyFromUah(valueUah, currency, usdRate);
  return String(Number(value.toFixed(4)));
}

function parseTariffPrice(value: string) {
  const normalized = value.trim().replace(",", ".");
  if (!normalized) return undefined;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseUsdRate(value: string) {
  const parsed = parseTariffPrice(value);
  return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

function nearlyEqual(first: number, second: number) {
  return Math.abs(first - second) < 0.000001;
}

function MonthTableCell({
  row,
  t,
  onDocumentsInfo,
  onUtilityMeterInfo,
}: {
  readonly row: MonthRow;
  readonly t: Record<string, string>;
  readonly onDocumentsInfo?: (row: MonthRow) => void;
  readonly onUtilityMeterInfo?: (row: MonthRow) => void;
}) {
  if (!onDocumentsInfo) {
    return row.utilityMeter && onUtilityMeterInfo ? (
      <TableValueInfo value={row.month} label={t.utilityMeter} onInfo={() => onUtilityMeterInfo(row)} />
    ) : row.month;
  }

  return (
    <span className="month-documents-cell-content">
      <button
        type="button"
        className="month-documents-button"
        onClick={() => onDocumentsInfo(row)}
        aria-label={`${t.documents}: ${row.month}`}
        aria-haspopup="dialog"
        title={t.documents}
      >
        <span>{row.month}</span>
      </button>
      {row.utilityMeter && onUtilityMeterInfo ? (
        <button
          type="button"
          className="table-info-button month-utility-info"
          aria-label={t.utilityMeter}
          onClick={() => onUtilityMeterInfo(row)}
        >
          <Info size={14} />
        </button>
      ) : null}
    </span>
  );
}

/** Net amount from the supplier's act, or nothing when the act is missing or DTEK owes nothing. */
function actAmountKop(row: MonthRow) {
  const amountKop = Math.round((row.receipt?.report?.payment.netUah ?? 0) * 100);
  return amountKop > 0 ? amountKop : undefined;
}

/** DTEK pays only for an ended commercial month in which it owes money. The act decides that, or the net payment until it arrives. */
function isPayableMonth(row: MonthRow, commercialDate: Date | undefined, today: string) {
  const month = monthKey(row.date);
  return commercialDate !== undefined && month >= monthKey(commercialDate) && month < today.slice(0, 7)
    && (row.receipt?.report ? actAmountKop(row) !== undefined : row.electricityPayment > 0);
}

function DocumentsModal({
  row,
  document,
  payments,
  fines,
  isPayable,
  t,
  lang,
  currency,
  onClose,
}: {
  readonly row: MonthRow;
  readonly document: MonthReceipt | null;
  readonly payments: PaymentsState;
  readonly fines?: MonthFines;
  /** True for an ended commercial month in which DTEK owes money. */
  readonly isPayable: boolean;
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly currency: Currency;
  readonly onClose: () => void;
}) {
  const [view, setView] = useState<DocumentsView>("list");
  const [documentUrl, setDocumentUrl] = useState("");
  const [isOpening, setIsOpening] = useState(false);
  const [error, setError] = useState("");
  const requestIdRef = useRef(0);
  const [editedPayment, setEditedPayment] = useState<MonthPayment>();
  const [isEditorDirty, setEditorDirty] = useState(false);
  const [leaveTarget, setLeaveTarget] = useState<"list" | "close">();
  const isPreviewing = view === "pdf";
  const isViewingDetails = view === "details";
  const month = monthKey(row.date);
  const paymentMonths = payments.access.status === "ready" ? payments.access.data.months : [];
  const canEditPayments = payments.access.status === "ready" && payments.access.data.canEdit;
  const monthPayments = paymentMonths.find((record) => record.month === month)?.payments ?? [];
  const canRecordPayment = isPayable && canEditPayments && !monthPayments.length;
  const isEditingPayment = view === "payment" && payments.access.status === "ready";

  const openEditor = (payment?: MonthPayment) => {
    setEditedPayment(payment);
    setEditorDirty(false);
    setLeaveTarget(undefined);
    setView("payment");
  };

  const openPreview = async () => {
    if (!document || isOpening) return;

    const requestId = ++requestIdRef.current;
    setView("pdf");
    setDocumentUrl("");
    setError("");
    setIsOpening(true);

    try {
      const url = await getMonthDocumentUrl(document.path);
      if (requestId === requestIdRef.current) setDocumentUrl(url);
    } catch (cause) {
      if (requestId === requestIdRef.current) {
        setError(cause instanceof Error ? cause.message : t.documentOpenFailed);
      }
    } finally {
      if (requestId === requestIdRef.current) setIsOpening(false);
    }
  };

  const leave = (target: "list" | "close") => {
    if (isEditingPayment && isEditorDirty && !leaveTarget) {
      setLeaveTarget(target);
      return;
    }
    if (target === "close") closeModal();
    else closeDocumentView();
  };

  const closeDocumentView = () => {
    setEditorDirty(false);
    setLeaveTarget(undefined);
    requestIdRef.current += 1;
    setView("list");
    setDocumentUrl("");
    setError("");
    setIsOpening(false);
  };

  const closeModal = () => {
    requestIdRef.current += 1;
    onClose();
  };

  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") leaveRef.current("close");
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, []);

  const paymentTitle = paymentCopy(lang)[!canEditPayments ? "view" : editedPayment ? "edit" : "record"];

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => leave("close")}>
      <section
        className={`info-modal modal-card documents-modal${isPreviewing ? " is-previewing" : ""}${isViewingDetails ? " is-details" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="documents-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="section-heading modal-heading">
          <div className="documents-modal-heading-copy">
            {view !== "list" ? (
              <button
                type="button"
                className="icon-button documents-modal-back"
                onClick={() => leave("list")}
                aria-label={t.backToDocuments}
                title={t.backToDocuments}
              >
                <ArrowLeft size={18} />
              </button>
            ) : null}
            <h2 id="documents-modal-title">
              {isPreviewing
                ? `${t.greenTariffReceipt} · ${row.month}`
                : isViewingDetails
                  ? `${t.receiptDetails} · ${row.month}`
                  : isEditingPayment
                    ? `${paymentTitle} · ${row.month}`
                  : `${t.documents} · ${row.month}`}
            </h2>
          </div>
          <button type="button" className="icon-button info-modal-close-top" onClick={() => leave("close")} aria-label={t.close}>
            <X size={18} />
          </button>
        </div>
        <div className={`info-modal-body documents-modal-body${isPreviewing ? " is-previewing" : ""}`}>
          {isPreviewing ? (
            documentUrl ? (
              <PdfPreview
                url={documentUrl}
                errorLabel={t.documentOpenFailed}
                loadingLabel={t.documentLoading}
                pageLabel={t.page}
              />
            ) : error ? (
              <p className="document-error pdf-preview-status">{error}</p>
            ) : (
              <p className="pdf-preview-status" role="status">{t.documentLoading}</p>
            )
          ) : isViewingDetails && document?.report ? (
            <GreenTariffReportDetails row={row} report={document.report} t={t} lang={lang} currency={currency} />
          ) : isEditingPayment && !canEditPayments ? (
            editedPayment ? <PaymentDetails payment={editedPayment} lang={lang} /> : null
          ) : isEditingPayment ? (
            <PaymentEditor
              payment={editedPayment}
              month={month}
              months={paymentMonths}
              dueKop={fines?.dueKop}
              lang={lang}
              change={payments.change}
              isLeaving={Boolean(leaveTarget)}
              onDirtyChange={setEditorDirty}
              onStay={() => setLeaveTarget(undefined)}
              onLeave={() => (leaveTarget === "close" ? closeModal() : closeDocumentView())}
              onDone={closeDocumentView}
            />
          ) : (
            <>
              <div className="document-item">
                <span className="document-type-icon"><FileText size={20} /></span>
                <span className="document-item-copy">
                  <strong>{t.greenTariffReceipt}</strong>
                  <small>{document ? `${formatFileSize(document.sizeBytes)} · ${document.contentType}` : t.documentMissing}</small>
                  {document || canRecordPayment ? (
                    <span className="document-actions">
                      {document ? (
                        <button
                          type="button"
                          className="document-action-button"
                          onClick={() => void openPreview()}
                          aria-label={t.openGreenTariffReceipt}
                        >
                          <Eye size={14} />
                          <span>{t.viewDocument}</span>
                        </button>
                      ) : null}
                      {document?.report ? (
                        <button
                          type="button"
                          className="document-action-button"
                          onClick={() => setView("details")}
                        >
                          <List size={14} />
                          <span>{t.viewReceiptDetails}</span>
                        </button>
                      ) : null}
                      {canRecordPayment ? (
                        <RecordPaymentButton lang={lang} onClick={() => openEditor()} />
                      ) : null}
                    </span>
                  ) : null}
                </span>
              </div>
              <PaymentsSection
                state={payments}
                payments={monthPayments}
                lang={lang}
                onEditPayment={openEditor}
              />
            </>
          )}
        </div>
      </section>
    </div>
  );
}

function formatFileSize(value: number) {
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

interface ReceiptReportRowData {
  readonly label: string;
  readonly value: string;
}

function GreenTariffReportDetails({
  row,
  report,
  t,
  lang,
  currency,
}: {
  readonly row: MonthRow;
  readonly report: GreenTariffReport;
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly currency: Currency;
}) {
  const [tab, setTab] = useState<ReceiptDetailsTab>("reconciliation");
  const reconciliation = useMemo(() => greenTariffReceiptReconciliation(row, report), [report, row]);

  return (
    <div className="receipt-details">
      <div className="segmented receipt-details-tabs" role="tablist" aria-label={t.receiptDetails}>
        <button
          type="button"
          role="tab"
          id="receipt-reconciliation-tab"
          aria-controls="receipt-details-panel"
          aria-selected={tab === "reconciliation"}
          className={tab === "reconciliation" ? "selected" : ""}
          onClick={() => setTab("reconciliation")}
        >
          {t.receiptReconciliation}
        </button>
        <button
          type="button"
          role="tab"
          id="receipt-data-tab"
          aria-controls="receipt-details-panel"
          aria-selected={tab === "data"}
          className={tab === "data" ? "selected" : ""}
          onClick={() => setTab("data")}
        >
          {t.receiptData}
        </button>
      </div>
      <div
        id="receipt-details-panel"
        className="receipt-details-tabpanel"
        role="tabpanel"
        aria-labelledby={tab === "reconciliation" ? "receipt-reconciliation-tab" : "receipt-data-tab"}
      >
        {tab === "reconciliation" ? (
          <GreenTariffReconciliationDetails
            reconciliation={reconciliation}
            t={t}
            lang={lang}
            currency={currency}
            usdRate={row.usdRate}
          />
        ) : (
          <GreenTariffReportData
            report={report}
            reconciliation={reconciliation}
            t={t}
            lang={lang}
            currency={currency}
            usdRate={row.usdRate}
          />
        )}
      </div>
    </div>
  );
}

function GreenTariffReconciliationDetails({
  reconciliation,
  t,
  lang,
  currency,
  usdRate,
}: {
  readonly reconciliation: ReturnType<typeof greenTariffReceiptReconciliation>;
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly currency: Currency;
  readonly usdRate: number;
}) {
  const summary = reconciliation.summary;
  const formatMoneyValue = (value: number) => formatNumber(moneyFromUah(value, currency, usdRate), 2, 2);

  return (
    <div className="receipt-reconciliation">
      <section className="receipt-summary">
        <h3>{t.receiptSummary}</h3>
        <dl>
          <div>
            <dt>{t.receiptNetPayout}</dt>
            <dd>{formatUahMoney(summary.netUah, currency, lang, usdRate)}</dd>
          </div>
          <div>
            <dt>{t.receiptPayableEnergy}</dt>
            <dd>{formatKwh(summary.supplierPayableKwh, lang)}</dd>
          </div>
          <div>
            <dt>{t.receiptWithheldTaxes}</dt>
            <dd>{formatUahMoney(summary.withheldUah, currency, lang, usdRate)}</dd>
          </div>
          <div>
            <dt>{t.receiptEffectiveNetRate}</dt>
            <dd>{formatOptionalRate(summary.effectiveNetUahPerKwh, currency, lang, usdRate)}</dd>
          </div>
        </dl>
      </section>
      <p className="receipt-energy-source">
        {reconciliation.energySource === "utility-meter" ? t.receiptEnergyFromMeter : t.receiptEnergyFromHa}
      </p>
      <ReceiptComparisonTable
        title={t.receiptGridEnergy}
        unit=""
        columns={[
          { label: t.import, value: reconciliation.grid.importKwh },
          { label: t.export, value: reconciliation.grid.exportKwh },
        ]}
        formatValue={(value) => formatKwh(value, lang)}
        t={t}
      />
      <ReceiptComparisonTable
        title={t.receiptPayableBalance}
        unit=""
        columns={[
          { label: t.receiptConsumer, value: reconciliation.payable.consumerKwh },
          { label: t.receiptSupplier, value: reconciliation.payable.supplierKwh },
        ]}
        formatValue={(value) => formatKwh(value, lang)}
        t={t}
      />
      <ReceiptComparisonTable
        title={t.receiptSettlement}
        unit={currency}
        columns={[
          { label: t.reportGross, value: reconciliation.settlement.grossUah },
          { label: t.reportNet, value: reconciliation.settlement.netUah },
        ]}
        formatValue={formatMoneyValue}
        t={t}
      />
      <ReceiptComparisonTable
        title={t.receiptTaxes}
        unit={currency}
        columns={[
          { label: t.reportPersonalIncomeTax, value: reconciliation.taxes.personalIncomeUah },
          { label: t.reportMilitaryLevy, value: reconciliation.taxes.militaryLevyUah },
        ]}
        formatValue={formatMoneyValue}
        t={t}
      />
    </div>
  );
}

interface ReceiptComparisonColumn {
  readonly label: string;
  readonly value: GreenTariffReconciliationValue;
}

function ReceiptComparisonTable({
  title,
  unit,
  columns,
  formatValue,
  t,
}: {
  readonly title: string;
  readonly unit: string;
  readonly columns: readonly [ReceiptComparisonColumn, ReceiptComparisonColumn];
  readonly formatValue: (value: number) => string;
  readonly t: Record<string, string>;
}) {
  return (
    <section className="receipt-comparison-section">
      <h3>{title}{unit ? <span>{unit}</span> : null}</h3>
      <table className="receipt-comparison-table">
        <thead>
          <tr>
            <th />
            {columns.map((column) => <th key={column.label}>{column.label}</th>)}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>{t.receiptValues}</th>
            {columns.map((column) => <td key={column.label}>{formatValue(column.value.receipt)}</td>)}
          </tr>
          <tr>
            <th>{t.solaroidValues}</th>
            {columns.map((column) => <td key={column.label}>{formatValue(column.value.solaroid)}</td>)}
          </tr>
          <tr className="receipt-comparison-delta">
            <th>{t.delta}</th>
            {columns.map((column) => (
              <td key={column.label}>
                <ReceiptDelta value={column.value} formatValue={formatValue} />
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </section>
  );
}

function ReceiptDelta({
  value,
  formatValue,
}: {
  readonly value: GreenTariffReconciliationValue;
  readonly formatValue: (value: number) => string;
}) {
  const normalizedDelta = Math.abs(value.delta) < 0.000001 ? 0 : value.delta;

  return (
    <span className="receipt-delta-value">
      <span>{normalizedDelta > 0 ? "+" : ""}{formatValue(normalizedDelta)}</span>
      <span>{value.deltaPercent === undefined ? "—" : `${formatNumber(value.deltaPercent, 2, 2)}%`}</span>
    </span>
  );
}

function GreenTariffReportData({
  report,
  reconciliation,
  t,
  lang,
  currency,
  usdRate,
}: {
  readonly report: GreenTariffReport;
  readonly reconciliation: ReturnType<typeof greenTariffReceiptReconciliation>;
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly currency: Currency;
  readonly usdRate: number;
}) {
  return (
    <div className="receipt-report">
      <ReceiptReportSection
        title={t.reportDocument}
        rows={[
          { label: t.reportAccount, value: report.account },
          { label: t.reportEic, value: report.eic },
          { label: t.reportActDate, value: formatReportDate(report.actDate, lang) },
        ]}
      />
      <ReceiptReportSection
        title={t.reportEnergy}
        rows={[
          { label: t.reportGridImport, value: formatKwh(report.energy.grid.importKwh, lang) },
          { label: t.reportGridExport, value: formatKwh(report.energy.grid.exportKwh, lang) },
          { label: t.reportConsumerPayable, value: formatKwh(report.energy.payable.consumerKwh, lang) },
          { label: t.reportSupplierPayable, value: formatKwh(report.energy.payable.supplierKwh, lang) },
        ]}
      />
      <section className="receipt-report-section">
        <h3>{t.reportPurchase}</h3>
        <div className="receipt-report-purchases">
          <ReceiptPurchaseDetails title={t.reportGreenTariff} purchase={report.purchase.greenTariff} t={t} lang={lang} currency={currency} usdRate={usdRate} />
          <ReceiptPurchaseDetails title={t.reportWeightedPrice} purchase={report.purchase.weightedPrice} t={t} lang={lang} currency={currency} usdRate={usdRate} />
        </div>
      </section>
      <ReceiptReportSection
        title={t.reportPayment}
        rows={[
          { label: t.reportGross, value: formatUahMoney(report.payment.grossUah, currency, lang, usdRate) },
          { label: t.reportPersonalIncomeTax, value: formatUahMoney(report.payment.taxes.personalIncomeUah, currency, lang, usdRate) },
          { label: t.reportMilitaryLevy, value: formatUahMoney(report.payment.taxes.militaryLevyUah, currency, lang, usdRate) },
          { label: t.reportNet, value: formatUahMoney(report.payment.netUah, currency, lang, usdRate) },
        ]}
      />
      <ReceiptReportSection
        title={t.receiptDerived}
        rows={[
          { label: t.receiptEffectiveGrossRate, value: formatOptionalRate(reconciliation.summary.effectiveGrossUahPerKwh, currency, lang, usdRate) },
          { label: t.receiptEffectiveNetRate, value: formatOptionalRate(reconciliation.summary.effectiveNetUahPerKwh, currency, lang, usdRate) },
          { label: t.receiptWithheldTaxRate, value: reconciliation.summary.withheldTaxPercent === undefined ? "—" : `${formatNumber(reconciliation.summary.withheldTaxPercent, 2, 2)}%` },
        ]}
      />
      <ReceiptArithmeticDetails arithmetic={reconciliation.arithmetic} t={t} lang={lang} currency={currency} usdRate={usdRate} />
    </div>
  );
}

function ReceiptArithmeticDetails({
  arithmetic,
  t,
  lang,
  currency,
  usdRate,
}: {
  readonly arithmetic: ReturnType<typeof greenTariffReceiptReconciliation>["arithmetic"];
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly currency: Currency;
  readonly usdRate: number;
}) {
  const checks = [
    { label: t.receiptSupplierPurchaseEnergy, value: arithmetic.supplierPayableKwh, format: (value: number) => formatKwh(value, lang) },
    { label: t.receiptGreenTariffAmount, value: arithmetic.greenTariffAmountUah, format: (value: number) => formatUahMoney(value, currency, lang, usdRate) },
    { label: t.receiptWeightedPriceAmount, value: arithmetic.weightedPriceAmountUah, format: (value: number) => formatUahMoney(value, currency, lang, usdRate) },
    { label: t.receiptGrossAmount, value: arithmetic.grossUah, format: (value: number) => formatUahMoney(value, currency, lang, usdRate) },
    { label: t.receiptNetAmount, value: arithmetic.netUah, format: (value: number) => formatUahMoney(value, currency, lang, usdRate) },
  ];

  return (
    <section className="receipt-report-section receipt-arithmetic">
      <h3>{t.receiptArithmetic}</h3>
      <div className="receipt-arithmetic-list">
        {checks.map((check) => (
          <section key={check.label} className="receipt-arithmetic-check">
            <h4>{check.label}</h4>
            <dl>
              <div><dt>{t.receiptPrinted}</dt><dd>{check.format(check.value.receipt)}</dd></div>
              <div><dt>{t.receiptCalculated}</dt><dd>{check.format(check.value.solaroid)}</dd></div>
              <div className="receipt-arithmetic-delta">
                <dt>{t.delta}</dt>
                <dd><ReceiptDelta value={check.value} formatValue={check.format} /></dd>
              </div>
            </dl>
          </section>
        ))}
      </div>
    </section>
  );
}

function formatOptionalRate(value: number | undefined, currency: Currency, lang: Lang, usdRate: number) {
  return value === undefined ? "—" : `${formatUahMoney(value, currency, lang, usdRate)} / ${energyUnit(lang)}`;
}

function ReceiptPurchaseDetails({
  title,
  purchase,
  t,
  lang,
  currency,
  usdRate,
}: {
  readonly title: string;
  readonly purchase: GreenTariffReport["purchase"]["greenTariff"];
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly currency: Currency;
  readonly usdRate: number;
}) {
  return (
    <section className="receipt-report-purchase">
      <h4>{title}</h4>
      <dl className="info-list receipt-report-list">
        <ReceiptReportRow label={t.reportQuantity} value={formatKwh(purchase.kwh, lang)} />
        <ReceiptReportRow
          label={t.reportPrice}
          value={currency === "UAH"
            ? `${formatNumber(purchase.priceKopPerKwh, 2, 2)} ${t.kopPerKwh}`
            : `${formatUahMoney(purchase.priceKopPerKwh / 100, currency, lang, usdRate)} / ${energyUnit(lang)}`}
        />
        <ReceiptReportRow label={t.reportAmount} value={formatUahMoney(purchase.amountUah, currency, lang, usdRate)} />
      </dl>
    </section>
  );
}

function ReceiptReportSection({ title, rows }: { readonly title: string; readonly rows: readonly ReceiptReportRowData[] }) {
  return (
    <section className="receipt-report-section">
      <h3>{title}</h3>
      <dl className="info-list receipt-report-list">
        {rows.map((row) => <ReceiptReportRow key={row.label} {...row} />)}
      </dl>
    </section>
  );
}

function ReceiptReportRow({ label, value }: ReceiptReportRowData) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function formatReportDate(value: string, lang: Lang) {
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.valueOf()) ? value : formatDayLabel(date, lang);
}

function ConsumedInfo({
  t,
  lang,
  currency,
  rows,
}: {
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly currency: Currency;
  readonly rows: readonly MonthRow[];
}) {
  const totals = rows.reduce(
    (sum, row) => {
      const tariff = tariffFromRow(row);
      const breakdown = importCostBreakdown(row.consumedDay, row.consumedNight, tariff);
      const dayCost = breakdown.discountedDay * row.importPriceDay + breakdown.regularDay * regularImportDayPrice(tariff);
      const nightCost = breakdown.discountedNight * row.importPriceNight + breakdown.regularNight * regularImportNightPrice(tariff);
      return {
        day: sum.day + row.consumedDay,
        night: sum.night + row.consumedNight,
        total: sum.total + row.consumedTotal,
        dayCost: sum.dayCost + moneyFromUah(dayCost, currency, row.usdRate),
        nightCost: sum.nightCost + moneyFromUah(nightCost, currency, row.usdRate),
        totalCost: sum.totalCost + moneyFromUah(dayCost + nightCost, currency, row.usdRate),
      };
    },
    { day: 0, night: 0, total: 0, dayCost: 0, nightCost: 0, totalCost: 0 },
  );

  return (
    <div className="info-stack">
      <ConsumedInfoTable
        label={t.energy}
        values={[
          formatKwh(totals.total, lang),
          formatKwh(totals.day, lang),
          formatKwh(totals.night, lang),
        ]}
        t={t}
      />
      <ConsumedInfoTable
        label={t.cost}
        values={[
          formatDisplayMoney(totals.totalCost, currency, lang),
          formatDisplayMoney(totals.dayCost, currency, lang),
          formatDisplayMoney(totals.nightCost, currency, lang),
        ]}
        t={t}
      />
      <p>{t.consumedCostInfo}</p>
    </div>
  );
}

function WithoutPlantConsumptionInfo({
  t,
  lang,
  currency,
  rows,
}: {
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly currency: Currency;
  readonly rows: readonly MonthRow[];
}) {
  const totals = rows.reduce(
    (sum, row) => {
      const projection = projectConsumptionWithoutPlant(
        row.consumedDay,
        row.consumedNight,
        lossesTotal(row),
        tariffFromRow(row),
      );
      return {
        consumedDay: sum.consumedDay + projection.consumedDay,
        consumedNight: sum.consumedNight + projection.consumedNight,
        consumedTotal: sum.consumedTotal + projection.consumedTotal,
        lossesDay: sum.lossesDay + projection.lossesDay,
        lossesNight: sum.lossesNight + projection.lossesNight,
        lossesTotal: sum.lossesTotal + projection.lossesTotal,
        projectedDay: sum.projectedDay + projection.projectedDay,
        projectedNight: sum.projectedNight + projection.projectedNight,
        projectedTotal: sum.projectedTotal + projection.projectedTotal,
        dayCost: sum.dayCost + moneyFromUah(projection.dayCost, currency, row.usdRate),
        nightCost: sum.nightCost + moneyFromUah(projection.nightCost, currency, row.usdRate),
        totalCost: sum.totalCost + moneyFromUah(projection.totalCost, currency, row.usdRate),
      };
    },
    {
      consumedDay: 0,
      consumedNight: 0,
      consumedTotal: 0,
      lossesDay: 0,
      lossesNight: 0,
      lossesTotal: 0,
      projectedDay: 0,
      projectedNight: 0,
      projectedTotal: 0,
      dayCost: 0,
      nightCost: 0,
      totalCost: 0,
    },
  );

  return (
    <WithoutPlantConsumption
      totals={totals}
      t={t}
      lang={lang}
      unit={energyUnit(lang)}
      formatEnergy={(value) => formatNumber(value, 2, 2)}
      formatMoney={(value) => formatDisplayMoney(value, currency, lang)}
    />
  );
}

function ConsumedInfoTable({
  label,
  values,
  t,
}: {
  readonly label: string;
  readonly values: readonly [total: string, day: string, night: string];
  readonly t: Record<string, string>;
}) {
  return (
    <section className="utility-comparison-section">
      <h3 className="utility-comparison-title">{label}</h3>
      <ChartInspector
        hint=""
        selection={{
          month: "",
          hideHeader: true,
          items: [
            { label: t.total, color: colors.ink, value: values[0], cells: [values[0]] },
            { label: t.day, color: colors.blue, value: values[1], cells: [values[1]] },
            { label: t.night, color: colors.indigo, value: values[2], cells: [values[2]] },
          ],
        }}
      />
    </section>
  );
}

function DayNightInfo({
  t,
  lang,
  day,
  night,
}: {
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly day: number;
  readonly night: number;
}) {
  return (
    <dl className="split-info">
      <div>
        <dt>{t.day}</dt>
        <dd>{formatKwh(day, lang)}</dd>
      </div>
      <div>
        <dt>{t.night}</dt>
        <dd>{formatKwh(night, lang)}</dd>
      </div>
    </dl>
  );
}

function ExportPricePopupInfo({
  t,
  grossDay,
  grossNight,
  netDay,
  netNight,
  personalIncomeTax,
  military,
}: {
  readonly t: Record<string, string>;
  readonly grossDay: string;
  readonly grossNight: string;
  readonly netDay: string;
  readonly netNight: string;
  readonly personalIncomeTax: string;
  readonly military: string;
}) {
  return (
    <div className="info-stack">
      <section className="utility-comparison-section">
        <h3 className="utility-comparison-title">{t.grossExportPrice}</h3>
        <ChartInspector
          hint=""
          selection={{
            month: "",
            hideHeader: true,
            items: [
              { label: t.day, color: colors.blue, value: grossDay, cells: [grossDay] },
              { label: t.night, color: colors.indigo, value: grossNight, cells: [grossNight] },
            ],
          }}
        />
      </section>
      <section className="utility-comparison-section">
        <h3 className="utility-comparison-title">{t.taxes}</h3>
        <ChartInspector
          hint=""
          selection={{
            month: "",
            hideHeader: true,
            items: [
              { label: t.personalIncomeTax, color: colors.rose, value: personalIncomeTax, cells: [personalIncomeTax] },
              { label: t.militaryTax, color: colors.orange, value: military, cells: [military] },
            ],
          }}
        />
      </section>
      <section className="utility-comparison-section">
        <h3 className="utility-comparison-title">{t.netExportPrice}</h3>
        <ChartInspector
          hint=""
          selection={{
            month: "",
            hideHeader: true,
            items: [
              { label: t.day, color: colors.blue, value: netDay, cells: [netDay] },
              { label: t.night, color: colors.indigo, value: netNight, cells: [netNight] },
            ],
          }}
        />
      </section>
    </div>
  );
}

function UtilityMeterInfo({
  row,
  t,
  lang,
}: {
  readonly row: MonthRow;
  readonly t: Record<string, string>;
  readonly lang: Lang;
}) {
  const meter = row.utilityMeter;
  if (!meter) return null;
  const diff = {
    importDay: meter.utility.importDay - meter.ha.importDay,
    importNight: meter.utility.importNight - meter.ha.importNight,
    exportDay: meter.utility.exportDay - meter.ha.exportDay,
    exportNight: meter.utility.exportNight - meter.ha.exportNight,
  };
  const formatMeterNumber = (value: number) => formatNumber(value, 2, 2);
  const signedMeterNumber = (value: number) => `${value > 0 ? "+" : ""}${formatMeterNumber(value)}`;

  return (
    <div className="info-stack">
      <UtilityComparisonTable
        title={t.import}
        t={t}
        rows={[
          {
            zone: t.day,
            dashboard: meter.ha.importDay,
            utility: meter.utility.importDay,
            delta: diff.importDay,
            higherIsBetter: false,
          },
          {
            zone: t.night,
            dashboard: meter.ha.importNight,
            utility: meter.utility.importNight,
            delta: diff.importNight,
            higherIsBetter: false,
          },
        ]}
        formatValue={formatMeterNumber}
        formatDelta={signedMeterNumber}
      />
      <UtilityComparisonTable
        title={t.export}
        t={t}
        rows={[
          {
            zone: t.day,
            dashboard: meter.ha.exportDay,
            utility: meter.utility.exportDay,
            delta: diff.exportDay,
            higherIsBetter: true,
          },
          {
            zone: t.night,
            dashboard: meter.ha.exportNight,
            utility: meter.utility.exportNight,
            delta: diff.exportNight,
            higherIsBetter: true,
          },
        ]}
        formatValue={formatMeterNumber}
        formatDelta={signedMeterNumber}
      />
      {meter.records ? <UtilityMeterWindowNote t={t} lang={lang} records={meter.records} /> : null}
      <p>{t.usedForCalculations}</p>
    </div>
  );
}

function UtilityComparisonTable({
  title,
  t,
  rows,
  formatValue,
  formatDelta,
}: {
  readonly title: string;
  readonly t: Record<string, string>;
  readonly rows: readonly {
    readonly zone: string;
    readonly dashboard: number;
    readonly utility: number;
    readonly delta: number;
    readonly higherIsBetter: boolean;
  }[];
  readonly formatValue: (value: number) => string;
  readonly formatDelta: (value: number) => string;
}) {
  const [day, night] = rows;
  const total = rows.reduce(
    (accumulator, row) => ({
      dashboard: accumulator.dashboard + row.dashboard,
      utility: accumulator.utility + row.utility,
      delta: accumulator.delta + row.delta,
    }),
    { dashboard: 0, utility: 0, delta: 0 },
  );
  const higherIsBetter = rows.every((row) => row.higherIsBetter);
  const deltaValue = (delta: number, base: number) => (
    <span className="utility-delta-value">
      <span>{formatDelta(delta)}</span>
      <span>{formatUnsignedPercentFromDelta(delta, base)}</span>
    </span>
  );
  const zones = [
    day,
    night,
    {
      zone: t.total,
      dashboard: total.dashboard,
      utility: total.utility,
      delta: total.delta,
      higherIsBetter,
    },
  ];

  return (
    <section className="utility-comparison-section">
      <h3 className="utility-comparison-title">{title}</h3>
      <div className="utility-meter-inspector">
        <ChartInspector
          hint=""
          selection={{
            month: "",
            columns: zones.map((zone) => zone.zone),
            items: [
              {
                label: t.dashboardValues,
                color: colors.ink,
                value: formatValue(zones[0].dashboard),
                cells: zones.map((zone) => formatValue(zone.dashboard)),
              },
              {
                label: t.meterValues,
                color: colors.ink,
                value: formatValue(zones[0].utility),
                cells: zones.map((zone) => formatValue(zone.utility)),
              },
              {
                label: t.delta,
                color: colors.ink,
                value: formatValue(zones[0].delta),
                cells: zones.map((zone) => deltaValue(zone.delta, zone.dashboard)),
                cellClassNames: zones.map((zone) => comparisonDeltaTone(zone.delta, zone.higherIsBetter)),
              },
            ],
          }}
        />
      </div>
    </section>
  );
}

function UtilityMeterWindowNote({
  t,
  lang,
  records,
}: {
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly records: NonNullable<MonthRow["utilityMeter"]>["records"];
}) {
  if (!records) return null;

  return (
    <p>
      {t.meterWindow
        .replace("{previous}", formatUtilityRecordDate(records.previous, lang))
        .replace("{current}", formatUtilityRecordDate(records.current, lang))}
    </p>
  );
}

function formatUtilityRecordDate(value: string, lang: Lang) {
  const date = new Date(value.replace(" ", "T"));

  if (Number.isNaN(date.getTime())) return value;

  return formatLocalizedDate(date, lang, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function unifiedCalculationInputs(
  row: MonthRow,
  t: Record<string, string>,
  currency: Currency,
  lang: Lang,
): readonly CalculationInputGroup[] {
  const displayMoney = (value: number) => formatDisplayMoney(moneyFromUah(value, currency, row.usdRate), currency, lang);
  const tariff = tariffFromRow(row);
  const linkedEnergy = (key: CalculationLinkKey, label: string, value: number) => (
    linkedValue(key, label, formatKwh(value, lang))
  );
  const linkedPrice = (key: CalculationLinkKey, label: string, value: number) => (
    linkedValue(key, label, <>{displayMoney(value)} / {energyUnit(lang)}</>)
  );

  return [
    {
      key: "energy",
      title: t.energy,
      rows: [
        {
          label: t.consumed,
          value: linkedEnergy("consumedTotal", t.consumed, row.consumedTotal),
          detail: <>{t.day} {linkedEnergy("consumedDay", `${t.consumed} · ${t.day}`, row.consumedDay)} · {t.night} {linkedEnergy("consumedNight", `${t.consumed} · ${t.night}`, row.consumedNight)}</>,
        },
        {
          label: t.import,
          value: linkedEnergy("importTotal", t.import, row.importTotal),
          detail: <>{t.day} {linkedEnergy("importDay", `${t.import} · ${t.day}`, row.importDay)} · {t.night} {linkedEnergy("importNight", `${t.import} · ${t.night}`, row.importNight)}</>,
        },
        {
          label: t.export,
          value: linkedEnergy("exportTotal", t.export, exportTotal(row)),
          detail: <>{t.day} {linkedEnergy("exportDay", `${t.export} · ${t.day}`, row.exportDay)} · {t.night} {linkedEnergy("exportNight", `${t.export} · ${t.night}`, row.exportNight)}</>,
        },
      ],
    },
    {
      key: "importPrices",
      title: t.importPrices,
      rows: [
        { label: t.day, value: linkedPrice("importPriceDay", `${t.importPrices} · ${t.day}`, row.importPriceDay) },
        { label: t.night, value: linkedPrice("importPriceNight", `${t.importPrices} · ${t.night}`, row.importPriceNight) },
      ],
    },
    ...(row.electricHeatingThresholdKwh ? [{
      key: "regularImportPrices",
      title: <>{t.after} {linkedValue("electricHeatingThreshold", t.electricHeatingThreshold, formatKwh(row.electricHeatingThresholdKwh, lang))}</>,
      rows: [
        { label: t.day, value: linkedPrice("regularImportPriceDay", `${t.regularTier} · ${t.day}`, regularImportDayPrice(tariff)) },
        { label: t.night, value: linkedPrice("regularImportPriceNight", `${t.regularTier} · ${t.night}`, regularImportNightPrice(tariff)) },
      ],
    }] : []),
    {
      key: "exportPrices",
      title: t.exportPriceInput,
      rows: [
        { label: t.day, value: linkedPrice("netExportPriceDay", `${t.exportPriceInput} · ${t.day}`, netExportPrice(row)) },
        { label: t.night, value: linkedPrice("netExportPriceNight", `${t.exportPriceInput} · ${t.night}`, netExportNightPrice(row)) },
      ],
    },
  ];
}

function UnifiedRoiInfo({
  row,
  commercialDate,
  dailyRows,
  t,
  currency,
  lang,
}: {
  readonly row: MonthRow;
  readonly commercialDate?: Date;
  readonly dailyRows: readonly MonthRow[];
  readonly t: Record<string, string>;
  readonly currency: Currency;
  readonly lang: Lang;
}) {
  return (
    <LinkedCalculation
      highlightLabel={t.highlightRelatedValue}
      inputs={unifiedCalculationInputs(row, t, currency, lang)}
      sections={[
        {
          key: "netPayment",
          title: t.netPayment,
          content: (
            <NetPaymentInfo
              row={row}
              commercialDate={commercialDate}
              dailyRows={dailyRows}
              t={t}
              currency={currency}
              lang={lang}
            />
          ),
        },
        {
          key: "roi",
          title: t.roi,
          content: <RoiInfo row={row} t={t} currency={currency} lang={lang} />,
        },
      ]}
    />
  );
}

interface RoiCostPart {
  readonly amount: number;
  readonly key: CalculationLinkKey;
}

function RoiInfo({
  row,
  t,
  currency,
  lang,
}: {
  readonly row: MonthRow;
  readonly t: Record<string, string>;
  readonly currency: Currency;
  readonly lang: Lang;
}) {
  const displayMoney = (value: number) => formatDisplayMoney(moneyFromUah(value, currency, row.usdRate), currency, lang);
  const costWithoutSolar = moneyFromUah(row.consumedPayment, currency, row.usdRate);
  const netPayment = moneyFromUah(row.electricityPayment, currency, row.usdRate);
  const roi = rowRoiMoney(row, currency);
  const tariff = tariffFromRow(row);
  const breakdown = importCostBreakdown(row.consumedDay, row.consumedNight, tariff);
  const costRows: StackedValueRow[] = [];
  const costParts: RoiCostPart[] = [];
  const consumedTotal = row.consumedDay + row.consumedNight;
  const tierShareFormula = (
    result: number,
    resultKey: CalculationLinkKey,
    tierTotal: React.ReactNode,
    zoneTotal: number,
    zoneKey: CalculationLinkKey,
    zoneLabel: string,
  ) => (
    <>
      {linkedValue(resultKey, zoneLabel, formatKwh(result, lang))} = {tierTotal} × {linkedValue(zoneKey, zoneLabel, formatNumber(zoneTotal, 2, 2))} / {linkedValue("consumedTotal", t.consumed, formatNumber(consumedTotal, 2, 2))}
    </>
  );
  const pushCostRow = (
    label: string,
    kwh: number,
    price: number,
    energyKey: CalculationLinkKey,
    priceKey: CalculationLinkKey,
    costKey: CalculationLinkKey,
    tone?: "day" | "night",
    detail?: React.ReactNode,
  ) => {
    if (kwh <= 0) return;
    const cost = kwh * price;
    costParts.push({ amount: cost, key: costKey });
    costRows.push({
      label,
      tone,
      value: (
        <>
          {linkedValue(costKey, `${t.electricityCostWithoutSolar} · ${label}`, displayMoney(cost))} = {linkedValue(priceKey, `${t.importPrices} · ${label}`, displayMoney(price))} × {linkedValue(energyKey, `${t.consumed} · ${label}`, formatKwh(kwh, lang))}
        </>
      ),
      detail,
    });
  };

  if (row.electricHeatingThresholdKwh) {
    const threshold = row.electricHeatingThresholdKwh;
    const thresholdValue = linkedValue("electricHeatingThreshold", t.electricHeatingThreshold, formatNumber(threshold, 2, 2));
    costRows.push({
      label: t.electricHeatingTier,
      value: <>{t.electricHeatingTier} · {linkedValue("electricHeatingThreshold", t.electricHeatingThreshold, formatKwh(threshold, lang))}</>,
      wide: true,
    });
    pushCostRow(
      t.day,
      breakdown.discountedDay,
      row.importPriceDay,
      "consumedTierDay",
      "importPriceDay",
      "consumedTierDayCost",
      "day",
      tierShareFormula(breakdown.discountedDay, "consumedTierDay", thresholdValue, row.consumedDay, "consumedDay", `${t.consumed} · ${t.day}`),
    );
    pushCostRow(
      t.night,
      breakdown.discountedNight,
      row.importPriceNight,
      "consumedTierNight",
      "importPriceNight",
      "consumedTierNightCost",
      "night",
      tierShareFormula(breakdown.discountedNight, "consumedTierNight", thresholdValue, row.consumedNight, "consumedNight", `${t.consumed} · ${t.night}`),
    );
    if (breakdown.regularDay > 0 || breakdown.regularNight > 0) {
      costRows.push({
        label: `${t.regularTier} · ${t.after}`,
        value: <>{t.regularTier} · {t.after} {linkedValue("electricHeatingThreshold", t.electricHeatingThreshold, formatKwh(threshold, lang))}</>,
        wide: true,
      });
    }
    const regularTierTotal = (
      <>
        ({linkedValue("consumedTotal", t.consumed, formatNumber(consumedTotal, 2, 2))} - {thresholdValue})
      </>
    );
    pushCostRow(
      t.day,
      breakdown.regularDay,
      regularImportDayPrice(tariff),
      "consumedRegularDay",
      "regularImportPriceDay",
      "consumedRegularDayCost",
      "day",
      tierShareFormula(breakdown.regularDay, "consumedRegularDay", regularTierTotal, row.consumedDay, "consumedDay", `${t.consumed} · ${t.day}`),
    );
    pushCostRow(
      t.night,
      breakdown.regularNight,
      regularImportNightPrice(tariff),
      "consumedRegularNight",
      "regularImportPriceNight",
      "consumedRegularNightCost",
      "night",
      tierShareFormula(breakdown.regularNight, "consumedRegularNight", regularTierTotal, row.consumedNight, "consumedNight", `${t.consumed} · ${t.night}`),
    );
  } else {
    pushCostRow(t.day, breakdown.regularDay, row.importPriceDay, "consumedDay", "importPriceDay", "consumedTierDayCost", "day");
    pushCostRow(t.night, breakdown.regularNight, row.importPriceNight, "consumedNight", "importPriceNight", "consumedTierNightCost", "night");
  }

  costRows.push({
    label: t.total,
    value: costParts.length > 1 ? (
      <>
        {linkedValue("costWithoutSolar", t.electricityCostWithoutSolar, <FormulaResult>{displayMoney(row.consumedPayment)}</FormulaResult>)} = {costParts.map((part, index) => (
          <React.Fragment key={part.key}>
            {index > 0 ? " + " : ""}
            {linkedValue(part.key, t.electricityCostWithoutSolar, displayMoney(part.amount))}
          </React.Fragment>
        ))}
      </>
    ) : linkedValue("costWithoutSolar", t.electricityCostWithoutSolar, <FormulaResult>{displayMoney(row.consumedPayment)}</FormulaResult>),
  });

  return (
    <CalculationSteps
      rows={[
        { label: t.electricityCostWithoutSolar, value: <CalculationTraceRows rows={costRows} /> },
        {
          label: t.roi,
          value: (
            <>
              <FormulaResult>{formatDisplayMoney(roi, currency, lang)}</FormulaResult> = {linkedValue("costWithoutSolar", t.electricityCostWithoutSolar, formatDisplayMoney(costWithoutSolar, currency, lang))} + {linkedValue("netPayment", t.netPayment, formatDisplayMoney(netPayment, currency, lang))}
            </>
          ),
        },
      ]}
    />
  );
}

interface ImportCostRowsOptions {
  readonly totalLabel?: string;
  readonly totalMultiplier?: number;
  readonly totalLinkKey?: CalculationLinkKey;
  readonly dayEnergyKey?: CalculationLinkKey;
  readonly nightEnergyKey?: CalculationLinkKey;
}

interface ImportCostPart {
  readonly amount: number;
  readonly key: CalculationLinkKey;
}

function NetPaymentInfo({
  row,
  commercialDate,
  dailyRows,
  t,
  currency,
  lang,
}: {
  readonly row: MonthRow;
  readonly commercialDate?: Date;
  readonly dailyRows: readonly MonthRow[];
  readonly t: Record<string, string>;
  readonly currency: Currency;
  readonly lang: Lang;
}) {
  const displayMoney = (value: number) => formatDisplayMoney(moneyFromUah(value, currency, row.usdRate), currency, lang);
  const displayMoneyMath = (value: number, linkKey?: CalculationLinkKey, label = t.netPayment): React.ReactNode => {
    const converted = displayMoney(value);
    const result = <FormulaResult>{converted}</FormulaResult>;
    const linkedResult = linkKey ? linkedValue(linkKey, label, result) : result;
    if (currency === "UAH") return linkedResult;
    return (
      <>
        {formatMoney(value, "UAH", lang)} / {formatNumber(row.usdRate, 2, 2)} = {linkedResult}
      </>
    );
  };
  const displayEnergyMath = (value: number) => formatNumber(value, 2, 2);
  const linkedEnergyMath = (key: CalculationLinkKey, label: string, value: number) => linkedValue(key, label, displayEnergyMath(value));
  const linkedPrice = (key: CalculationLinkKey, label: string, value: number) => linkedValue(key, label, displayMoney(value));
  const tariff = tariffFromRow(row);
  const importCostRows = (
    breakdown: ImportCostBreakdown,
    {
      totalLabel = t.total,
      totalMultiplier = 1,
      totalLinkKey,
      dayEnergyKey,
      nightEnergyKey,
    }: ImportCostRowsOptions = {},
  ) => {
    const rows: StackedValueRow[] = [];
    const costParts: ImportCostPart[] = [];
    const displayCostPart = (value: number) => formatDisplayMoney(moneyFromUah(value, currency, row.usdRate), currency, lang, value === 0);
    const pushCostRow = (
      label: string,
      kwh: number,
      price: number,
      costKey: CalculationLinkKey,
      priceKey: CalculationLinkKey,
      energyKey?: CalculationLinkKey,
      tone?: "day" | "night",
      showZero = false,
    ) => {
      if (kwh <= 0 && !showZero) return;
      const cost = kwh * price;
      costParts.push({ amount: cost, key: costKey });
      rows.push({
        label,
        tone,
        value: (
          <>
            {displayMoneyMath(cost, costKey, label)} = {linkedPrice(priceKey, `${t.importPrices} · ${label}`, price)} × {energyKey ? linkedEnergyMath(energyKey, label, kwh) : displayEnergyMath(kwh)}
          </>
        ),
      });
    };

    if (row.electricHeatingThresholdKwh) {
      const hasRegularTier = breakdown.regularDay > 0 || breakdown.regularNight > 0;
      pushCostRow(t.day, breakdown.discountedDay, row.importPriceDay, "paymentTierDayCost", "importPriceDay", hasRegularTier ? undefined : dayEnergyKey, "day");
      pushCostRow(t.night, breakdown.discountedNight, row.importPriceNight, "paymentTierNightCost", "importPriceNight", hasRegularTier ? undefined : nightEnergyKey, "night");
      if (hasRegularTier) {
        rows.push({ label: `${t.after} ${formatKwh(row.electricHeatingThresholdKwh, lang)}`, wide: true });
      }
      pushCostRow(t.day, breakdown.regularDay, regularImportDayPrice(tariff), "paymentRegularDayCost", "regularImportPriceDay", undefined, "day");
      pushCostRow(t.night, breakdown.regularNight, regularImportNightPrice(tariff), "paymentRegularNightCost", "regularImportPriceNight", undefined, "night");
    } else {
      pushCostRow(t.day, breakdown.discountedDay, row.importPriceDay, "paymentTierDayCost", "importPriceDay", dayEnergyKey, "day");
      pushCostRow(t.night, breakdown.discountedNight, row.importPriceNight, "paymentTierNightCost", "importPriceNight", nightEnergyKey, "night");
      pushCostRow(t.day, breakdown.regularDay, regularImportDayPrice(tariff), "paymentRegularDayCost", "importPriceDay", dayEnergyKey, "day");
      pushCostRow(t.night, breakdown.regularNight, regularImportNightPrice(tariff), "paymentRegularNightCost", "importPriceNight", nightEnergyKey, "night");
    }

    rows.push({
      label: totalLabel,
      value: costParts.length > 1 ? (
        <>
          {displayMoneyMath(breakdown.total * totalMultiplier, totalLinkKey, totalLabel)} = {costParts.map((part, index) => (
            <React.Fragment key={part.key}>
              {index > 0 ? " + " : ""}
              {linkedValue(part.key, totalLabel, displayCostPart(part.amount))}
            </React.Fragment>
          ))}
        </>
      ) : (
        displayMoneyMath(breakdown.total * totalMultiplier, totalLinkKey, totalLabel)
      ),
    });

    if (totalMultiplier < 0) {
      rows[rows.length - 1] = {
        label: totalLabel,
        value: (
          <>
            {displayMoneyMath(breakdown.total * totalMultiplier, totalLinkKey, totalLabel)} = -({costParts.length > 1 ? costParts.map((part, index) => (
              <React.Fragment key={part.key}>
                {index > 0 ? " + " : ""}
                {linkedValue(part.key, totalLabel, displayCostPart(part.amount))}
              </React.Fragment>
            )) : displayMoney(breakdown.total)})
          </>
        ),
      };
    }
    return rows;
  };
  const importTotalValue = Math.max(row.importTotal, 0);
  const transitionRows = commercialTransitionRows(row, commercialDate, dailyRows);
  const rows: MathInfoRow[] = []

  if (transitionRows) {
    const beforeExport = transitionRows.before.reduce((sum, current) => sum + exportTotal(current), 0);
    const afterExport = transitionRows.after.reduce((sum, current) => sum + exportTotal(current), 0);
    const beforeImportDay = transitionRows.before.reduce((sum, current) => sum + current.importDay, 0);
    const beforeImportNight = transitionRows.before.reduce((sum, current) => sum + current.importNight, 0);
    const beforePayment = transitionRows.before.reduce((sum, current) => sum + current.electricityPayment, 0);
    const afterPayment = transitionRows.after.reduce((sum, current) => sum + current.electricityPayment, 0);
    const beforeImportCostBreakdown = importCostBreakdown(beforeImportDay, beforeImportNight, tariff);
    const beforeImportCost = beforeImportCostBreakdown.total;
    const beforeImportCostParts = row.electricHeatingThresholdKwh ? [
      beforeImportCostBreakdown.discountedDay * row.importPriceDay,
      beforeImportCostBreakdown.discountedNight * row.importPriceNight,
      beforeImportCostBreakdown.regularDay * regularImportDayPrice(tariff),
      beforeImportCostBreakdown.regularNight * regularImportNightPrice(tariff),
    ] : [
      beforeImportCostBreakdown.regularDay * row.importPriceDay,
      beforeImportCostBreakdown.regularNight * row.importPriceNight,
    ];
    const displayCostPart = (value: number) => formatDisplayMoney(moneyFromUah(value, currency, row.usdRate), currency, lang, value === 0);
    const afterPaidExport = transitionRows.after.reduce(
      (sum, current) => {
        const paid = exportPayoutSplit(current);
        return { day: sum.day + paid.day, night: sum.night + paid.night };
      },
      { day: 0, night: 0 },
    );
    const afterPaidExportTotal = afterPaidExport.day + afterPaidExport.night;
    rows.push(
      {
        label: t.exportedOffset,
        value: (
          <StackedValues
            rows={[
              {
                label: t.beforeCommercialDate,
                value: (
                  <>
                    {displayMoney(0)} = {displayEnergyMath(beforeExport)} × {displayMoney(0)} ({t.exportUnpaid})
                  </>
                ),
              },
              {
                label: t.fromCommercialDate,
                value: hasSplitExportPrice(row) ? (
                  <StackedValues
                    rows={[
                      {
                        label: t.day,
                        value: <>{displayMoney(afterPaidExport.day * netExportPrice(row))} = {displayEnergyMath(afterPaidExport.day)} × {linkedPrice("netExportPriceDay", `${t.exportPriceInput} · ${t.day}`, netExportPrice(row))}</>,
                        tone: "day" as const,
                      },
                      {
                        label: t.night,
                        value: <>{displayMoney(afterPaidExport.night * netExportNightPrice(row))} = {displayEnergyMath(afterPaidExport.night)} × {linkedPrice("netExportPriceNight", `${t.exportPriceInput} · ${t.night}`, netExportNightPrice(row))}</>,
                        tone: "night" as const,
                      },
                      { label: t.total, value: displayMoneyMath(afterPayment, "afterPayment", t.fromCommercialDate) },
                    ]}
                  />
                ) : (
                  <>
                      {displayMoneyMath(afterPayment, "afterPayment", t.fromCommercialDate)} = {displayEnergyMath(afterPaidExportTotal)} × {linkedPrice("netExportPriceDay", t.exportPriceInput, netExportPrice(row))}
                  </>
                ),
              },
            ]}
          />
        ),
      },
      {
        label: t.netPayment,
        value: (
          <StackedValues
            rows={[
              {
                label: t.beforeCommercialDate,
                value: (
                  <>
                    {displayMoneyMath(beforePayment, "beforePayment", t.beforeCommercialDate)} = -({beforeImportCostParts.map((part, index) => (
                      <React.Fragment key={index}>
                        {index > 0 ? " + " : ""}
                        {displayCostPart(part)}
                      </React.Fragment>
                    ))})
                  </>
                ),
              },
              { label: t.fromCommercialDate, value: displayMoneyMath(afterPayment, "afterPayment", t.fromCommercialDate) },
              {
                label: t.total,
                value: (
                  <>
                    {displayMoneyMath(row.electricityPayment, "netPayment", t.netPayment)} = {linkedValue("beforePayment", t.beforeCommercialDate, displayMoney(beforePayment))} + {linkedValue("afterPayment", t.fromCommercialDate, displayMoney(afterPayment))}
                  </>
                ),
              },
            ]}
          />
        ),
      },
    );
  } else if (!row.isCommercial) {
    rows.push(
      {
        label: t.exportedOffset,
        value: `${t.exportUnpaid}: ${formatKwh(exportTotal(row), lang)} → ${displayMoney(0)}`,
      },
      {
        label: t.netPayment,
        value: (
          <CalculationTraceRows rows={importCostRows(importCostBreakdown(row.importDay, row.importNight, tariff), {
            totalLabel: t.netPayment,
            totalMultiplier: -1,
            totalLinkKey: "netPayment",
            dayEnergyKey: "importDay",
            nightEnergyKey: "importNight",
          })} />
        ),
      },
    );
  } else if (row.balance < 0) {
    const surplus = Math.abs(row.balance);
    const paidSurplus = exportPayoutSplit(row);
    rows.push(
      {
        label: `${t.netSurplus} · ${energyUnit(lang)}`,
        value: (
          <>
            {linkedValue("netSurplus", t.netSurplus, <FormulaResult>{displayEnergyMath(surplus)}</FormulaResult>)} = {linkedEnergyMath("exportTotal", t.export, exportTotal(row))} - {linkedEnergyMath("importTotal", t.import, row.importTotal)}
          </>
        ),
      },
      {
        label: t.netPayment,
        value: hasSplitExportPrice(row) ? (
          <CalculationTraceRows
            rows={[
              {
                label: t.day,
                value: <>{displayMoney(paidSurplus.day * netExportPrice(row))} = {displayEnergyMath(paidSurplus.day)} × {linkedPrice("netExportPriceDay", `${t.exportPriceInput} · ${t.day}`, netExportPrice(row))}</>,
              },
              {
                label: t.night,
                value: <>{displayMoney(paidSurplus.night * netExportNightPrice(row))} = {displayEnergyMath(paidSurplus.night)} × {linkedPrice("netExportPriceNight", `${t.exportPriceInput} · ${t.night}`, netExportNightPrice(row))}</>,
              },
              { label: t.total, value: displayMoneyMath(row.electricityPayment, "netPayment", t.netPayment) },
            ]}
          />
        ) : (
          <>
              {displayMoneyMath(row.electricityPayment, "netPayment", t.netPayment)} = {linkedEnergyMath("netSurplus", t.netSurplus, surplus)} × {linkedPrice("netExportPriceDay", t.exportPriceInput, netExportPrice(row))}
          </>
        ),
      },
    );
  } else if (importTotalValue <= 0) {
    rows.push({
      label: t.netPayment,
      value: displayMoneyMath(row.electricityPayment, "netPayment", t.netPayment),
    });
  } else {
    const dayShare = row.importDay / importTotalValue;
    const nightShare = row.importNight / importTotalValue;
    const coveredDay = exportTotal(row) * dayShare;
    const coveredNight = exportTotal(row) * nightShare;
    const remainingDay = row.importDay - coveredDay;
    const remainingNight = row.importNight - coveredNight;
    const remainingTotal = remainingDay + remainingNight;
    rows.push(
      {
        label: `${t.exportedOffset} · ${energyUnit(lang)}`,
        value: (
          <CalculationTraceRows
            rows={[
              {
                label: t.day,
                value: (
                  <>
                    {linkedValue("coveredImportDay", `${t.exportedOffset} · ${t.day}`, <FormulaResult>{displayEnergyMath(coveredDay)}</FormulaResult>)} = {linkedEnergyMath("exportTotal", t.export, exportTotal(row))} × {linkedEnergyMath("importDay", `${t.import} · ${t.day}`, row.importDay)} / {linkedEnergyMath("importTotal", t.import, row.importTotal)}
                  </>
                ),
              },
              {
                label: t.night,
                value: (
                  <>
                    {linkedValue("coveredImportNight", `${t.exportedOffset} · ${t.night}`, <FormulaResult>{displayEnergyMath(coveredNight)}</FormulaResult>)} = {linkedEnergyMath("exportTotal", t.export, exportTotal(row))} × {linkedEnergyMath("importNight", `${t.import} · ${t.night}`, row.importNight)} / {linkedEnergyMath("importTotal", t.import, row.importTotal)}
                  </>
                ),
              },
            ]}
          />
        ),
      },
      {
        label: `${t.remainingImport} · ${energyUnit(lang)}`,
        value: (
          <CalculationTraceRows
            rows={[
              {
                label: t.day,
                value: (
                  <>
                    {linkedValue("remainingImportDay", `${t.remainingImport} · ${t.day}`, <FormulaResult>{displayEnergyMath(remainingDay)}</FormulaResult>)} = {linkedEnergyMath("importDay", `${t.import} · ${t.day}`, row.importDay)} - {linkedEnergyMath("coveredImportDay", `${t.exportedOffset} · ${t.day}`, coveredDay)}
                  </>
                ),
              },
              {
                label: t.night,
                value: (
                  <>
                    {linkedValue("remainingImportNight", `${t.remainingImport} · ${t.night}`, <FormulaResult>{displayEnergyMath(remainingNight)}</FormulaResult>)} = {linkedEnergyMath("importNight", `${t.import} · ${t.night}`, row.importNight)} - {linkedEnergyMath("coveredImportNight", `${t.exportedOffset} · ${t.night}`, coveredNight)}
                  </>
                ),
              },
              {
                label: t.total,
                value: (
                  <>
                    <FormulaResult>{displayEnergyMath(remainingTotal)}</FormulaResult> = {linkedEnergyMath("remainingImportDay", `${t.remainingImport} · ${t.day}`, remainingDay)} + {linkedEnergyMath("remainingImportNight", `${t.remainingImport} · ${t.night}`, remainingNight)}
                  </>
                ),
              },
            ]}
          />
        ),
      },
      {
        label: t.netPayment,
        value: (
          <CalculationTraceRows rows={importCostRows(importCostBreakdown(remainingDay, remainingNight, tariff), {
            totalLabel: t.netPayment,
            totalMultiplier: -1,
            totalLinkKey: "netPayment",
            dayEnergyKey: "remainingImportDay",
            nightEnergyKey: "remainingImportNight",
          })} />
        ),
      },
    );
  }

  return <CalculationSteps rows={rows} />;
}

function commercialTransitionRows(row: MonthRow, commercialDate: Date | undefined, dailyRows: readonly MonthRow[]) {
  if (!commercialDate) return undefined;
  const commercialPeriodStart = monthStart(commercialDate);
  if (!sameMonth(row.date, commercialPeriodStart) || row.date >= commercialPeriodStart) return undefined;

  const rows = dailyRows.filter((current) => sameMonth(current.date, row.date));
  if (!rows.length) return undefined;

  return {
    before: rows.filter((current) => current.date < commercialPeriodStart),
    after: rows.filter((current) => current.date >= commercialPeriodStart),
  };
}

interface InvestmentBreakdownRow {
  readonly id: string;
  readonly label: string;
  readonly date?: string;
  readonly amountUsd: number;
  readonly usdRate: number;
  readonly tone: string;
}

function InvestmentBreakdown({
  t,
  lang,
  spendings,
  spendingUsdRateById,
}: {
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly spendings: readonly PlantSpending[];
  readonly spendingUsdRateById: ReadonlyMap<number, number>;
}) {
  const sortedSpendings = [...spendings].sort((first, second) => (
    first.date.getTime() - second.date.getTime() || first.id - second.id
  ));
  const spendingLabels = {
    initialInvestment: t.initialInvestment,
    damageReplacement: t.damageReplacement,
    improvement: t.improvement,
  };
  const investmentRows: readonly InvestmentBreakdownRow[] = sortedSpendings.map((spending) => ({
    id: `spending-${spending.id}`,
    label: plantSpendingTypeLabel(spending.type, spendingLabels),
    date: spending.type === "initial" ? undefined : formatLaunchDate(spending.date, lang),
    amountUsd: spending.amountUsd,
    usdRate: spendingUsdRateById.get(spending.id) ?? 1,
    tone: spending.type === "initial" ? "green" : spending.type === "damage_replacement" ? "rose" : "indigo",
  }));
  const totalUsd = investmentRows.reduce((sum, row) => sum + row.amountUsd, 0);
  const totalUah = investmentRows.reduce((sum, row) => sum + moneyFromUsd(row.amountUsd, "UAH", row.usdRate), 0);

  return (
    <div className="info-stack investment-breakdown">
      <p>{t.investmentInfo}</p>
      <div className="chart-inspector investment-breakdown-inspector">
        <table className="chart-inspector-table investment-breakdown-table">
          <colgroup>
            <col style={{width: "30%"}} />
            <col style={{width: "23%"}} />
            <col style={{width: "47%"}} />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">USD</th>
              <th scope="col">USD/UAH</th>
              <th scope="col">UAH</th>
            </tr>
          </thead>
          <tbody>
            {investmentRows.map((row) => (
              <React.Fragment key={row.id}>
                <tr className={`investment-breakdown-subheading ${row.tone}`}>
                  <th colSpan={3} scope="rowgroup">
                    <span className="investment-breakdown-subheading-content">
                      <span>{row.label}</span>
                      {row.date ? <span className="investment-breakdown-subheading-date">{row.date}</span> : null}
                    </span>
                  </th>
                </tr>
                <tr className="investment-breakdown-values">
                  <td>{formatDisplayMoney(row.amountUsd, "USD", lang)}</td>
                  <td>{formatDisplayMoney(row.usdRate, "UAH", lang)}</td>
                  <td>{formatDisplayMoney(moneyFromUsd(row.amountUsd, "UAH", row.usdRate), "UAH", lang)}</td>
                </tr>
              </React.Fragment>
            ))}
            <tr className="investment-breakdown-subheading investment-breakdown-total-heading">
              <th colSpan={3} scope="rowgroup">{t.total}</th>
            </tr>
            <tr className="investment-breakdown-values investment-breakdown-total-values">
              <td>{formatDisplayMoney(totalUsd, "USD", lang)}</td>
              <td />
              <td>{formatDisplayMoney(totalUah, "UAH", lang)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PvSpecTable({
  field,
  t,
  lang,
  showLocation,
  title,
}: {
  readonly field: PvField;
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly showLocation: boolean;
  readonly title: string;
}) {
  const coordinate = pvCoordinate(field);
  const location = coordinate ? `${formatNumber(coordinate.lat, 6, 4)}, ${formatNumber(coordinate.lng, 6, 4)}` : undefined;
  const items: readonly ChartInspectorItem[] = [
    { label: t.power, color: colors.amber, value: formatKwp(field.power / 1000, lang), cells: [formatKwp(field.power / 1000, lang)] },
    { label: t.azimuth, color: colors.blue, value: `${formatNumber(field.azimuth, 0, 0)}°`, cells: [`${formatNumber(field.azimuth, 0, 0)}°`] },
    { label: t.slope, color: colors.indigo, value: `${formatNumber(field.slope, 0, 0)}°`, cells: [`${formatNumber(field.slope, 0, 0)}°`] },
    { label: t.loss, color: colors.rose, value: `${formatNumber(field.loss, 2, 0)}%`, cells: [`${formatNumber(field.loss, 2, 0)}%`] },
    { label: t.mounting, color: colors.green, value: formatMounting(field.mounting, lang), cells: [formatMounting(field.mounting, lang)] },
    { label: t.elevation, color: colors.ink, value: `${formatNumber(field.elevation, 0, 0)} m`, cells: [`${formatNumber(field.elevation, 0, 0)} m`] },
    ...(showLocation && coordinate && location ? [{
      label: t.location,
      color: colors.ink,
      value: location,
      cells: [
        <a
          className="pv-location-link"
          href={`https://www.google.com/maps?q=${coordinate.lat},${coordinate.lng}`}
          target="_blank"
          rel="noreferrer"
          key="location"
        >
          {location}
        </a>,
      ],
    }] : []),
  ];

  return (
    <ChartInspector
      hint=""
      selection={{
        month: title,
        columns: [t.value],
        items,
      }}
    />
  );
}

interface ExpensesInfoProps {
  readonly t: Record<string, string>;
  readonly lang: Lang;
  readonly currency: Currency;
  readonly spendings: readonly PlantSpending[];
  readonly spendingUsdRateById: ReadonlyMap<number, number>;
}

function ExpensesInfo({ t, lang, currency, spendings, spendingUsdRateById }: ExpensesInfoProps) {
  const spendingLabels = {
    initialInvestment: t.initialInvestment,
    damageReplacement: t.damageReplacement,
    improvement: t.improvement,
  };
  const totals = plantSpendingTypeTotals(
    spendings,
    (spending) => moneyFromUsd(spending.amountUsd, currency, spendingUsdRateById.get(spending.id) ?? 1),
  );

  return (
    <MathInfo
      className="expenses-info"
      rows={totals.map(({ type, amount }) => ({
        label: plantSpendingTypeLabel(type, spendingLabels),
        value: <FormulaResult>{formatDisplayMoney(amount, currency, lang)}</FormulaResult>,
      }))}
    />
  );
}

function Th({
  label,
  infoLabel,
  onInfo,
  sort,
}: {
  readonly label: string;
  readonly infoLabel?: string;
  readonly onInfo?: () => void;
  readonly sort: TableHeaderSort;
}) {
  return (
    <th aria-sort={sort.direction}>
      <span className="table-heading">
        <TableSortButton label={label} sort={sort} />
        {onInfo ? (
          <button type="button" className="table-info-button" aria-label={infoLabel ?? label} onClick={onInfo}>
            <Info size={14} />
          </button>
        ) : null}
      </span>
    </th>
  );
}

if (APP_MODE === "ha" && API_URL && RUNTIME_ACCESS_TOKEN) {
  configureDashboardAccess({
    apiUrl: API_URL,
    token: RUNTIME_ACCESS_TOKEN,
    tokenKind: "ingest",
  });
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {APP_MODE === "portal" ? <PortalRoot /> : <App />}
  </React.StrictMode>,
);
