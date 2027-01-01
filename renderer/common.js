"use strict";

// Shared helpers for the InsuranceClient renderer.
// Load this file before any page-specific logic script.

// API host. The value is defined once in config.js (API_DOMAIN) and handed over
// by renderer/preload.js. Never hardcode a domain here - the fallbacks below
// only apply when common.js runs outside the Electron shell (unit tests, a
// plain-browser preview).
const FALLBACK_API_BASE = "https://bulsig.online";
const FALLBACK_WS_URL = "wss://bulsig.online/ws";

const BridgeConfig = (typeof window !== "undefined" && window.bridge) || {};

const API_BASE = String(BridgeConfig.ApiBase || FALLBACK_API_BASE).replace(
  /\/+$/,
  ""
);
const WS_URL = String(BridgeConfig.WsUrl || FALLBACK_WS_URL).replace(/\/+$/, "");

const ROLE_LABELS = { 1: "Admin", 2: "Worker", 3: "Client" };

// ---------------------------------------------------------------------------
// Internationalisation (Bulgarian + English).
//
// Default language is Bulgarian. The user can switch with the language button
// in the header; the choice is persisted in localStorage under "lang".
// ---------------------------------------------------------------------------
const I18N = {
  en: {
    brand: "Insurance Console",
    // Broker requests sent from the BrokerClient: the cards on the dashboard and
    // the form opened from one.
    "requests.title": "Broker requests",
    "requests.cardChip": "Broker request",
    "requests.cardTitle": "Request",
    "requests.searchPlaceholder": "Search requests…",
    "requests.empty": "No broker requests.",
    "requests.status.pending": "Awaiting approval",
    "requests.status.approved": "Approved",
    "requests.status.rejected": "Rejected",
    "requests.status.cancelled": "Withdrawn",
    // Card pre-payment the broker took from the BrokerClient for this request.
    "requests.payment.title": "Card payment",
    "requests.payment.paid": "Paid by card",
    "requests.payment.open": "Card payment pending",
    "requests.payment.failed": "Card payment failed",
    "requests.payment.expired": "Card payment expired",
    "requests.payment.cancelled": "Card payment cancelled",
    "requests.payment.paidAmount": "Paid by card: {amount}",
    "requests.payment.paidHint":
      "The broker's customer paid by card. The money is already on the broker's account; saving the policy still charges the normal broker price.",
    "requests.payment.openHint":
      "The broker has started a card payment for this request. It is not confirmed yet.",
    "requests.fields.title": "Policy details",
    "requests.infoTitle": "Client and vehicle",
    "requests.fields.country": "Country",
    "requests.fields.clientName": "Client name",
    "requests.fields.address": "Address",
    "requests.fields.chassisNumber": "VIN (chassis number)",
    "requests.fields.carBrand": "Car brand",
    "requests.fields.carModel": "Car model",
    "requests.fields.color": "Color",
    "requests.fields.carNumber": "Car number",
    "requests.fields.policyNumber": "Policy number",
    "requests.fields.blancNumber": "Blanc number",
    "requests.fields.duration": "Duration",
    "requests.fields.vehicleType": "Vehicle type",
    "requests.fields.startDate": "Start date",
    "requests.fields.currency": "Currency",
    // The vehicle facts Bulins asks for, with the portal's own words.
    "requests.fields.engineNumber": "Engine number",
    "requests.fields.carBrandOther": "Other car brand",
    "requests.fields.carModelOther": "Other car model",
    "requests.fields.vehicleTypeVolume": "Vehicle type by volume / weight / seats",
    "requests.fields.engineCapacity": "Engine capacity",
    "requests.fields.coupe": "Body type (coupe)",
    "requests.fields.vehicleKind": "Vehicle kind",
    "requests.fields.seats": "Number of seats",
    "requests.fields.doors": "Number of doors",
    "requests.fields.alarm": "Alarm",
    "requests.fields.mode": "Request mode",
    "requests.mode.express": "Express request",
    "requests.mode.standard": "Standard request",
    "requests.mode.expressShort": "Express",
    "requests.mode.standardShort": "Standard",
    "requests.mode.expressHint": "faster processing",
    "requests.mode.standardHint": "slower processing",
    "requests.notProvided": "not provided",
    "requests.unreadBrokerMessage": "New message from the broker",
    "requests.brokerMessage": "From the broker",
    "requests.brokerEditing": "Broker is editing",
    "requests.claimed": "Claimed",
    "requests.lowPrioritySection": "Low priority — being worked on",
    "requests.brokerEditingHint":
      "The broker is editing this request. It comes back when they save.",
    "requests.alreadyClaimed":
      "Another employee is already working on this request.",
    "requests.deletedWhileWorking":
      "The broker deleted this request, so this policy cannot be saved. Nothing you typed was sent.",
    "requests.refundWhileWorking":
      "The broker requested a refund for this card payment. Stop processing this request; your claim was released so the office can decide the refund.",
    "requests.withdrawn": "The broker withdrew this request.",
    "requests.documents": "Documents",
    "requests.conversation": "Conversation",
    "requests.print": "Print",
    "requests.broker": "Broker",
    "requests.office": "Office",
    "requests.open": "Open form",
    "requests.reject": "Reject",
    "requests.rejectConfirm": "Reject this request?",
    "requests.rejectPrompt": "Why is it rejected?",
    "requests.rejected": "The request was rejected.",
    "requests.saveAccepts": "Saving the policy accepts this request.",
    "requests.replyPlaceholder": "Answer the broker…",
    "requests.loadFailed": "The broker requests could not be loaded.",
    "requests.archiveSection": "Handled requests · {n}",
    "requests.archiveHint":
      "Requests accepted or declined today. They are kept until the end of the day so this search can still find them.",
    "add.notProvidedByBroker": "not provided by the broker",
    username: "Username",
    password: "Password",
    branch: "Branch",
    login: "Login",
    // Labels of the eye button in a password field. The label names the action
    // the click performs: "Show password" while the field is still masked.
    showPassword: "Show password",
    hidePassword: "Hide password",
    enterCredentials: "Enter username and password",
    accessDenied: "Access Denied",
    sessionExpired: "Session expired",
    serverError: "Server Error",
    blockedBeforeServer:
      "The request was blocked before reaching the server (hosting firewall, antivirus or network proxy)",
    "net.connected": "Connected",
    "net.offline": "Offline",
    "net.checking": "Checking…",
    "net.slow": "Slow connection",
    "login.retrying": "Server unreachable — retrying…",
    "login.retryingSlow": "The server is slow — retrying…",
    "login.signingIn": "Signing in…",
    "login.waitingServer": "Waiting for the server…",
    "login.offline": "No connection — the server is unreachable",
    "login.success": "Login successful — loading…",
    "login.elapsed": "{seconds} s",
    // Terminal outcomes that are not an answer from the API. A slow server, a
    // network with no answer at all, a captive portal and an incomplete answer
    // are different problems and must not all read "Server Error".
    "login.timeout":
      "The server did not answer in time — your login may already have been accepted. Please try again.",
    "login.networkFailed":
      "No answer from the server — check the network connection and try again.",
    "login.noToken":
      "The server's answer was incomplete — please try again.",
    // The login request carries the branch, and the server refuses a branch that
    // was disabled or renamed. Say when the dropdown could not be confirmed.
    "login.branchListUnverified":
      "The branch list could not be loaded from the server, so the selected branch may be out of date.",
    branchChanged:
      "Your branch “{from}” is no longer available; using “{to}”.",
    // A forced logout (expired or replaced token) explains itself on the form.
    "login.replaced":
      "Your login was replaced by a newer one. Please sign in again.",
    logout: "Logout",

    "nav.dashboard": "Dashboard",
    "nav.users": "Users",
    "nav.passwordRequests": "Password requests",
    "nav.branches": "Branches",
    "nav.insurances": "Insurances",
    "nav.insurancesByDate": "Insurances by date",
    "nav.currentCash": "Current cash",
    "nav.reconcile": "Reconcile daily report",
    "nav.diagnostics": "Diagnostics",
    "nav.settings": "Settings",
    settingsSaved: "Setting saved",

    // Admin and employee > Bills. Every live broker; a broker with an open
    // bill is paid here, a broker with none can be given balance upfront
    // (credit). Employees see the total only, admins also the quick breakdown.
    "nav.bills": "Bills",
    "bills.hint":
      "Every broker; pick a bill and record the payment, or add balance a broker leaves upfront.",
    "bills.subtitleAdmin":
      "Every broker. Unpaid bills come with their quick breakdown and each is paid on its own: by branch cash, as a handover, or with handover credit. A broker with no bill can be given balance upfront as credit.",
    "bills.subtitleEmployee":
      "Every broker. Pick a bill and record the payment, or add balance a broker leaves upfront.",
    "bills.billingOff":
      "Billing is switched off on the server; paying a bill is not available right now.",
    "bills.statBrokers": "Brokers with unpaid bills",
    "bills.statTotal": "Total outstanding",
    "bills.empty": "No brokers yet.",
    // Bills tab: Unpaid / Paid switch (admins). The paid list keeps the settled
    // bills reachable after their broker leaves the unpaid list.
    "bills.modeOpen": "Unpaid",
    "bills.modePaid": "Paid",
    "bills.paidSubtitle":
      "Bills already paid, newest period first. Pick a broker's name to open its balance history.",
    "bills.paidEmpty": "No paid bill yet.",
    "bills.paidAt": "Paid at",
    "bills.paidBy": "Paid by",
    "bills.colTotal": "Total due",
    "bills.colPeriod": "Period",
    "bills.colCarried": "Prev. period",
    "bills.colPeriodOwed": "Owed for period",
    "bills.colPeriodTotal": "Total",
    "bills.colPaidInPeriod": "Payments during the period",
    "bills.colPayable": "Left to pay",
    "bills.colStatus": "Status",
    "bills.billSelect": "Bill to pay",
    "bills.pay": "Pay",
    "bills.payTitle": "Pay bill",
    "bills.payInfo": "{broker} · {period} · total due: {amount}",
    // A broker payment (a top-up or a hand-over) can be connected to a bill.
    "bills.colBill": "Bill",
    "bills.connectPayment": "Connect to bill",
    "bills.connectPaymentHint":
      "Connect this payment to one of the broker's bills, or take it off. The money is then counted in that bill's period.",
    "bills.connectPaymentInfo": "Payment {amount} · {date}",
    "bills.connectPaymentNone": "No bill",
    "bills.connectPaymentSaved": "Payment connected to the bill",
    "bills.connectPaymentCleared": "Payment disconnected from the bill",
    "bills.method": "Payment method",
    "bills.methodCash": "Branch cash",
    "bills.methodHandover": "Hand over to the owner",
    "bills.methodCredit": "Use handover credit",
    "bills.recipient": "Received by",
    "bills.recipientPlaceholder": "Name of the person who took the money",
    "bills.amountReceived": "Amount received",
    "bills.amountHint":
      "At least {amount}. Anything above the bill stays on the broker's balance as credit for the next bill.",
    "bills.amountTooLow": "The amount must be at least {amount}.",
    "bills.paid": "Bill paid",
    "bills.paidCredit": "Bill paid from handover credit",
    "bills.paidWithCredit": "Bill paid — {amount} kept as credit",
    "bills.creditUsed": "Handover credit applied",
    "bills.addBalance": "Add balance",
    "bills.addBalanceInfo": "Money upfront for {broker} (no open bill).",
    "bills.addBalanceHint":
      "The money stays on the broker's balance as credit and the next bill takes it off.",
    "bills.upfrontReason": "Upfront payment (credit)",
    "bills.balanceAdded": "Balance added",
    "bills.skipCutoff": "Skip cutoff",
    "bills.skipCutoffHint":
      "Do not cut the broker off for this bill; it stays open and can be paid later. Works for this one bill only.",
    "bills.turnOnCutoff": "Turn on cutoff",
    "bills.turnOnCutoffHint":
      "Restore the automatic cut-off for this bill. An overdue bill will block the broker again.",
    "bills.cutOffSkippedSaved": "Cut-off skipped for this bill",
    "bills.cutOffRestoredSaved": "Cut-off turned back on for this bill",
    "bills.cutOffSkippedTag": "cut-off skipped",
    "bills.cutOffSkippedHint":
      "The cut-off is skipped for this bill — the broker is not blocked for it. Works for this one bill only.",
    "err.billSkipOnlyOpen": "Only an unpaid bill can skip the cut-off",
    "bills.dueWithCut": "by {due} 23:59 · blocked from {cut} 00:00",
    "bills.dueBy": "by {due} 23:59",
    "bills.cutFrom": "blocked from {cut} 00:00",
    // The selected bill's running account (same figures as the website's
    // bills table). Statuses follow the website's wording.
    "bills.carriedOwedHint":
      "Still owed from the previous period — added to this bill.",
    "bills.carriedCreditHint":
      "Credit from the previous period — taken off this bill.",
    "bills.periodOwedHint":
      "This period's policies, before the balance from the previous period is added.",
    "bills.periodTotalHint":
      "This period's charges plus the balance from the previous period. Positive = credit overflowing into the next bill; negative = still owed.",
    "bills.paidInPeriodHint":
      "Payments made during this period, including handover credit applied to the bill.",
    "bills.payableHint": "What still has to be paid on this bill.",
    "bills.exceedsPolicies":
      "This bill asks {amount} more than the policies in it — the office has to correct it.",
    "bills.statusOpen": "Open",
    "bills.statusPaid": "Paid",
    "bills.statusCarried": "Included in a later bill",
    "bills.statusAdjusted": "Adjusted",
    "bills.statusCredit": "Covered by credit",
    "bills.statusPaidInPeriod": "Covered by payments",
    "bills.statusPartial": "Partly covered",
    "bills.statusAnomaly": "Check with the office",
    "bills.breakdownTitle": "Quick breakdown",
    "bills.breakdownDuration": "{count} × {duration} days{annulled}",
    "bills.breakdownDurationAnnulled": " ({n} annulled)",
    "bills.breakdownAnnulled": "Annulled policies: {count}",
    "bills.breakdownCarriedOver": "Unpaid from a previous period: {amount} EUR",
    "bills.breakdownCreditPrev": "Credit from previous period: -{amount} EUR",
    "bills.breakdownCreditNext": "Credit to next period: {amount} EUR",
    "bills.breakdownCreditApplied": "Handover credit applied: {amount} EUR",
    "bills.breakdownRevival": "Reinstated policy #{policy}: {amount} EUR",
    "bills.breakdownAdjusted":
      "Adjusted: was {was} EUR, now {now} EUR ({reason})",
    "bills.breakdownSub":
      "Sub-broker: charged {charged} EUR · to us {cost} EUR · profit {profit} EUR",
    "err.billNotOpen": "This bill is no longer open for payment",
    "err.billAmountTooLow": "The amount is below what is left to pay",
    "err.billsNoCredit": "No handover credit is available",
    "err.billsNoUnpaid": "No unpaid bill for this broker",
    "err.branchRequired": "A branch is required for a cash payment",

    // Admin > Profits. The Bulins prices and the per-policy small profits stay
    // on the admin's PC: they live in localStorage and only the report is
    // computed from the policies the server already returns.
    "nav.profits": "Profits",
    "profits.localOnly":
      "Calculated on this computer only - the prices below are never uploaded to the server.",
    "profits.settings": "Bulins price and small profit",
    "profits.settingsHint":
      "Per policy: clean profit = base insurance price - Bulins price + the small profit entered below, and the Bulins payment is the Bulins price - that small profit. A walk-in uses the walk-in price, a broker policy the broker price. Only policies with a Bulins price are counted. Picking a new date recalculates the report straight away; press Calculate to apply the prices below and save them on this computer.",
    "profits.bulinsTable": "Bulins price (per policy)",
    "profits.profitTable": "Small profit (per policy)",
    "profits.type": "Vehicle type",
    "profits.otherType": "Other",
    "profits.otherDuration": "Other",
    "profits.emptyHint":
      "Leave a cell empty to leave those policies out of the report entirely until a price is filled in.",
    "profits.saved": "Saved on this computer",
    "profits.unsaved": "Not saved - press Calculate",
    "profits.calculate": "Calculate",
    "profits.period": "Period",
    "profits.day": "Day",
    "profits.month": "Month",
    "profits.custom": "Custom",
    "profits.today": "Today",
    "profits.thisMonth": "This month",
    "profits.previousPeriod": "Previous period",
    "profits.nextPeriod": "Next period",
    "profits.from": "From",
    "profits.to": "To",
    "profits.days": "days",
    "profits.totalIncome": "Total income",
    "profits.totalIncomeHint":
      "The price of every counted policy, without the annulled, deleted and unpriced ones.",
    "profits.bulinsPayment": "Bulins payment",
    "profits.bulinsPaymentHint":
      "The Bulins price of every counted policy minus the small profit kept on its type and duration.",
    "profits.profit": "Clean profit",
    "profits.profitHint":
      "Base insurance price minus Bulins price plus the small profit, for every counted policy.",
    "profits.calcHint":
      "Clean profit = base insurance price - Bulins price + small profit, and Bulins payment = Bulins price - small profit, so base insurance price = Bulins payment + clean profit. A walk-in uses the walk-in price, a broker policy the broker price.",
    "profits.scopeHint":
      "Only border-tariff policies are counted. A policy paid in lira is counted in euros at its branch tariff, next to the euro ones. An annulled policy counts only when the broker pays for it (broker fault): the fee that was kept is income and nothing is paid to Bulins for it. A refunded annulment, a deleted policy and a medical or civil liability policy are never part of the figures. The period's cash expenses and hand-overs are reported in their own section below and never change the profit.",
    "profits.walkIn": "Walk-in",
    "profits.broker": "Broker",
    "profits.walkInProfit": "Walk-in clean profit",
    "profits.walkInProfitHint":
      "Walk-in price minus Bulins price plus the small profit, for every counted walk-in policy.",
    "profits.brokerProfit": "Broker clean profit",
    "profits.brokerProfitHint":
      "Broker price minus Bulins price plus the small profit, for every counted broker policy.",
    "profits.channel": "Payment channel",
    "profits.byChannel": "By payment channel",
    "profits.policies": "Policies",
    "profits.policiesHint":
      "Annulled, deleted and unpriced policies are not counted.",
    "profits.unpriced":
      "{n} policies in the period have no Bulins price for their type and duration and are not included in any figure.",
    "profits.refunded":
      "{n} annulled policies in the period were refunded in full (no fault, or the employee at fault) and are not counted.",
    "profits.otherCurrency":
      "{n} policies in the period are in another currency with no euro price in their branch tariff and are not included.",
    "profits.otherKind":
      "{n} medical / civil liability policies in the period are not part of this report: they are priced by hand, not from the border tariff.",
    "profits.dailyReport": "Daily report",
    "profits.monthlyReport": "Monthly report",
    "profits.statistics": "Statistics",
    "profits.byType": "By vehicle type",
    "profits.byDuration": "By duration",
    "profits.margin": "Margin",
    "profits.bestDay": "Best day",
    "profits.bestMonth": "Best month",
    "profits.sellingDays": "Days with sales",
    "profits.avgProfitPerPolicy": "Average clean profit per policy",
    "profits.avgIncomePerPolicy": "Average income per policy",
    "profits.avgProfitPerDay": "Average clean profit per selling day",
    "profits.refresh": "Refresh",
    // The expenses and the money handed over in the period. They are read from
    // GET /reports/cash-outflow and shown next to the profit figures - never
    // netted into them: an expense is money the branch spent, a hand-over is
    // money resting with a person.
    "profits.cashSection": "Expenses and hand-overs",
    "profits.cashHint":
      "What left the branches in this period, next to the profit they made. An expense is money spent by hand from a branch's drawer; a refund of an annulled or deleted policy lowers the drawer too, but it is a policy movement, not a spend, so it is not counted here. A hand-over is cash resting with a person - it leaves the drawer without being spent - and the figures show how much of it is still out.",
    "profits.expenses": "Expenses",
    "profits.expensesHint":
      "{n} expenses in the period. Money spent by hand from a branch's drawer; refunds of annulled or deleted policies are not counted.",
    "profits.handedOverCash": "Cash handed over",
    "profits.handedOverCashHint":
      "{n} hand-overs in the period. Money handed to a person from a branch's drawer or from its cash from brokers, whether it has come back or not.",
    "profits.cashReturned": "Returned",
    "profits.cashReturnedHint":
      "{n} returns in the period. Money that came back from a hand-over, into a drawer or straight to the company bank.",
    "profits.stillHandedOver": "Still handed over",
    "profits.stillHandedOverHint":
      "The part of this period's hand-overs that has not come back yet, whatever period the money returns in.",
    "profits.cashUndone":
      "{n} hand-overs of the period were deleted instead of returned: {amount} went back and is not counted.",
    "profits.brokerHandovers": "Broker hand-overs",
    "profits.brokerHandoversHint":
      "{n} broker hand-overs in the period. Money a broker paid to the owner from its balance - it never left a branch drawer, so it is kept apart.",
    "profits.cashByBranch": "Expenses and hand-overs by branch",
    "profits.cashEmpty": "No expenses and no hand-overs in this period.",
    "profits.cashNoBranch": "No branch",
    "profits.cashOtherCurrency":
      "{n} expenses and hand-overs of the period are in another currency and are not included.",

    // The money that came in from brokers, tied to the BILLING PERIOD the
    // payment was made for (GET /reports/bill-payments). Read next to the
    // profit of the selected period - never netted into it.
    "profits.inflowSection": "Cash inflow by billing period",
    "profits.inflowHint":
      "What brokers paid for a billing period, read next to the profit the period made. Every payment belongs to the period of the bill it settles (or, without a bill, to the period of its own day), so it stays in that period whatever day it was paid. Handover credit spent on a bill is the handover's own money and is not counted twice.",
    "profits.inflowTotal": "Cash inflow",
    "profits.inflowTotalHint":
      "{n} payments for the billing period(s) of this selection.",
    "profits.inflowCash": "Branch cash",
    "profits.inflowCashHint": "{n} payments taken at a branch.",
    "profits.inflowHandover": "Handover to the owner",
    "profits.inflowHandoverHint": "{n} handovers paid to the owner.",
    "profits.inflowByPeriod": "Cash inflow per billing period",
    "profits.inflowPeriod": "Billing period",
    "profits.inflowPayments": "Payments",
    "profits.inflowEmpty":
      "No broker payment belongs to the billing period(s) of this selection.",
    "profits.inflowOtherCurrency":
      "{n} payments of the period are in another currency and are not included.",

    // Admin > Employees > Employee statistics: how many insurances each employee
    // wrote per shift (day vs night) and the averages for each. The report opens
    // from a button inside the Employees tab; the figures come from
    // GET /reports/shifts, so every PC shows the same numbers.
    "nav.employeeStatistics": "Employee statistics",
    "employeeStats.back": "Back to employees",
    "employeeStats.hint":
      "How many insurances each employee created per shift, with the day and the night shift kept apart. A shift is a streak of one employee's insurances: it ends at their last insurance before a longer pause, so the end is around 19:30 / 07:30 but never exactly.",
    "employeeStats.from": "From",
    "employeeStats.to": "To",
    "employeeStats.previousPeriod": "Previous period",
    "employeeStats.nextPeriod": "Next period",
    "employeeStats.last7": "Last 7 days",
    "employeeStats.yesterday": "Yesterday",
    "employeeStats.thisMonth": "This month",
    "employeeStats.refresh": "Refresh",
    "employeeStats.shiftHours": "Shift hours",
    "employeeStats.shiftHoursHint":
      "The two times only decide whether a shift counts as day or night: each streak is labelled by where most of its insurances fall. A pause longer than the minutes below ends the shift, and the next insurance starts a new one.",
    "employeeStats.dayStart": "Day shift starts",
    "employeeStats.nightStart": "Night shift starts",
    "employeeStats.gap": "Shift ends after (minutes)",
    "employeeStats.badDayHour":
      "The day shift must start at a time of day (HH:MM).",
    "employeeStats.badNightHour":
      "The night shift must start at a time of day (HH:MM).",
    "employeeStats.sameHours":
      "The night shift must start at a different time than the day shift.",
    "employeeStats.hourOrder":
      "The night shift must start after the day shift - the day shift cannot cross midnight.",
    "employeeStats.badGap":
      "The shift end must be a whole number of minutes between 15 and 1440.",
    "employeeStats.dayShift": "Day shift ({window})",
    "employeeStats.nightShift": "Night shift ({window})",
    "employeeStats.bothShifts": "Both shifts",
    "employeeStats.policies": "Insurances",
    "employeeStats.policiesHint":
      "Deleted insurances are not counted; an annulled one still counts, it was written.",
    "employeeStats.employees": "Employees",
    "employeeStats.shifts": "Shifts",
    "employeeStats.shiftsHint":
      "One employee's streak of insurances. This is the base of the average per shift.",
    "employeeStats.shiftSpan": "Shift",
    "employeeStats.avgPerShift": "Average per shift",
    "employeeStats.avgPerShiftHint":
      "Insurances divided by the shifts worked.",
    "employeeStats.avgPerWorker": "Average per employee",
    "employeeStats.avgPerDay": "Average per day",
    "employeeStats.avgPerWorkerDay": "Average per employee-day",
    "employeeStats.avgPerWorkerDayHint":
      "Insurances divided by (employees x days of the period) - the same person on the same day counts once.",
    "employeeStats.perEmployee": "Per employee",
    "employeeStats.perDay": "Per day",
    "employeeStats.employee": "Employee",
    "employeeStats.day": "Day",
    "employeeStats.night": "Night",
    "employeeStats.avgShiftColumn": "Avg / shift",
    "employeeStats.avgDayColumn": "Avg / day",
    "employeeStats.empty": "No insurance was created in this period.",
    "employeeStats.footnote":
      "A shift ends at the last insurance before a pause longer than the one set above, and the next insurance starts a new one. A streak is day or night by where most of its policies fall; a night that starts before the day shift is dated the previous day.",

    // Admin > Employees: the monthly payroll. The base salary, the mistakes and
    // the history live on the server (Requests/Payroll.js in the server repo), so
    // every admin PC shows the same money. A salary month is the calendar month.
    "nav.employees": "Employees",
    "salary.hint":
      "What the branch pays its workers and the people employed outside it - drivers, cleaners and so on. The salaries and the mistakes are kept on the server.",
    "salary.cycleHint":
      "Salaries are paid a month back: in December the November salary is paid. A salary month is the calendar month - the 1st to its last day - and the mistakes start from zero on the 1st. Click a card to record a mistake, the amount to change the base salary, and the mistakes row for the history.",
    "salary.cardHint": "Click to record a mistake",
    "salary.editBaseHint": "Click to change the base salary",
    "salary.lastMistake": "Last",
    "salary.kindWorker": "Insurance employee",
    "salary.kindEmployee": "Outside employee",
    "salary.addEmployee": "Add employee",
    "salary.employeeName": "Name",
    "salary.employeeNameHint": "Ivan Petrov",
    "salary.position": "Position",
    "salary.positionHint": "Driver, cleaner, cashier, ...",
    "salary.employeeAdded": "{n} added to the payroll",
    "salary.employeeRemoved": "{n} removed from the payroll",
    "salary.removeEmployeeConfirm":
      "Remove {n} from the payroll? The salary history is kept.",
    "salary.removeEmployee": "Remove employee",
    "salary.removeFromPayroll": "Remove from payroll",
    "salary.untrackWorkerConfirm":
      "Remove {n} from the payroll? The account stays active and nothing is deleted - only the salary tracking stops.",
    "salary.previousPeriod": "Previous month",
    "salary.nextPeriod": "Next month",
    "salary.currentPeriod": "Month being paid",
    "salary.currentShort": "current",
    "salary.employeesCount": "People",
    "salary.employeesCountHint": "Workers and outside employees on the payroll.",
    "salary.basePayroll": "Base payroll",
    "salary.basePayrollHint": "The base salaries of the month, before the mistakes.",
    "salary.mistakeTotal": "Mistakes",
    "salary.mistakeTotalHint": "What the mistakes of the month take away.",
    "salary.toPay": "To pay",
    "salary.toPayHint":
      "Base salaries minus the mistakes of the month and what has already been paid.",
    "salary.baseSalary": "Base salary",
    "salary.mistakes": "Mistakes",
    "salary.deductions": "Taken away",
    "salary.net": "To pay",
    "salary.noMistakes": "No mistakes",
    "salary.mistakeOne": "1 mistake",
    "salary.mistakeMany": "{n} mistakes",
    "salary.addMistake": "Add mistake",
    "salary.mistakeAmount": "Amount",
    "salary.mistakeReason": "Reason",
    "salary.mistakeReasonHint": "What happened",
    "salary.mistakeDate": "Date",
    "salary.noReason": "No reason given",
    "salary.removeMistake": "Remove this mistake",
    "salary.removeConfirm": "Remove the mistake of {v} from {u}?",
    "salary.mistakeSaved": "Mistake of {v} recorded for {u}",
    "salary.mistakeRemoved": "Mistake removed",
    "salary.baseSaved": "The base salary of {u} is now {v}",
    "salary.history": "History",
    "salary.historyHint":
      "What every salary month of this person came to. Open a month to see its mistakes; the × takes one back.",
    "salary.historyEmpty": "No salary month has been recorded for this person yet.",
    "salary.periodColumn": "Salary month",
    "salary.barTitle": "{net} of {base} left",
    "salary.noEmployees": "Nobody is on the payroll yet.",
    "salary.errAmount": "Enter an amount greater than zero.",
    "salary.errBase": "The base salary must be zero or a positive amount.",
    "salary.errName": "Enter a name.",
    "salary.errPosition": "Enter the position.",

    // Confirming the payment of a salary month: the money leaves one of the
    // branch's cash pools (the office drawer or its cash from brokers) or the
    // bank account, and IS an expense (POST /admin/payroll/employees/:id/payments).
    // A month may be paid in PARTS: every payment picks its own source, and a
    // payment from cash from brokers or the bank never touches a drawer while it
    // still counts as an expense of the day.
    "salary.confirmPayment": "Confirm payment",
    "salary.confirmPaymentHint":
      "Confirm this month's salary was paid; it is recorded as an expense of the branch's office drawer, its cash from brokers or the bank account.",
    "salary.payRest": "Pay the rest",
    "salary.payTitle": "Confirm salary payment",
    "salary.payInfo": "{name} - {period}: {amount} to pay.",
    "salary.payAmount": "Amount to pay now",
    "salary.payMethod": "Paid from",
    "salary.methodCash": "Office drawer",
    "salary.methodBroker": "Cash from brokers",
    "salary.methodBank": "Bank account",
    "salary.payExpenseHint":
      "The money leaves {branch}'s office drawer and counts as an expense of the day. The month is marked paid and cannot be paid twice.",
    "salary.payBrokerHint":
      "The money leaves {branch}'s cash from brokers (kept apart from the office drawer) and counts as an expense of the day. The month is marked paid and cannot be paid twice.",
    "salary.payBankHint":
      "No drawer is touched: the money is paid from the bank account and still counts as an expense of the day. The month is marked paid and cannot be paid twice.",
    "salary.payDate": "Paid at",
    "salary.paymentRecorded":
      "{amount} paid to {name}, recorded as an expense of the drawer",
    "salary.paymentRecordedBroker":
      "{amount} paid to {name} from cash from brokers, recorded as an expense",
    "salary.paymentRecordedBank":
      "{amount} paid to {name} from the bank account, recorded as an expense",
    "salary.paid": "Paid",
    "salary.paidOn": "Paid on {d}",
    "salary.partlyPaid": "Partly paid",
    "salary.paidSoFar": "Paid {paid} - {remaining} left",
    "salary.paidSummary": "Paid {amount} on {d} by {u}",
    "salary.paidSummaryBroker":
      "Paid {amount} on {d} by {u} from cash from brokers",
    "salary.paidSummaryBank": "Paid {amount} on {d} by {u} from the bank",
    "salary.undoPayment": "Undo payment",
    "salary.undoPaymentConfirm":
      "Undo the payment of {name} for {period}? The expense of {amount} is taken back from the drawer, or removed when the bank or cash from brokers paid it.",
    "salary.paymentRemoved": "The payment of {n} is undone",
    "salary.alreadyPaid": "The salary of this month has already been paid",
    "salary.nothingToPay": "There is nothing to pay for this month",
    "salary.paymentNotFound": "The salary payment was not found",
    "salary.badPeriod": "The salary month must be YYYY-MM",
    "salary.overpay": "That is more than what is still left to pay for this month",
    "salary.oneCurrency":
      "This month is already being paid in another currency. Undo those payments first.",
    "salary.badMethod": "Pick where the salary is paid from",

    // The same Employees tab seen by a WORKER (role 2): only their own balance
    // for the salary month, with the mistakes that made it up. Nothing about
    // anybody else is ever read for them (GET /payroll/me).
    "salary.ownTitle": "My month",
    "salary.ownHint":
      "Your salary for the month being paid now - salaries are paid a month back, so in December it is the November salary. An annulment tax charged to you appears here as a mistake, described by the blanc number of its insurance.",
    "salary.ownBalance": "Your balance this month",
    "salary.ownNetHint":
      "Base salary minus the mistakes of the month and what has already been paid.",
    "salary.ownBase": "Base salary",
    "salary.ownMistakes": "Mistakes",
    "salary.ownList": "This month's mistakes",
    "salary.ownNoMistakes": "No mistakes this month.",
    "salary.ownEmptyTitle": "No salary set for you yet",
    "salary.ownEmptyHint":
      "The branch sets your salary. As soon as it is, this month appears here.",
    "salary.ownPeriod": "Salary month",
    "salary.ownPaid": "Paid on {d}",
    "salary.ownPaidPartly": "Paid {paid} of {net} so far",

    // Admin > Annulled: the annulments employees sent, waiting for the tax and
    // the fault to be decided.
    "nav.annulled": "Annulled",
    "annulled.pendingShort": "awaiting decision",
    "annulled.hint":
      "Every annulment an employee sends waits here until an admin decides its tax and who is at fault. Nothing is refunded before that decision, so the policy keeps counting as a normal one.",
    "annulled.emptyTitle": "Nothing to decide",
    "annulled.emptyHint":
      "An insurance annulled by an employee appears here, on its own card.",
    "refunds.heading": "Card refund requests - insurance not created yet",
    "refunds.hint":
      "These requests were paid by card but no policy exists yet. Approving returns the full total to the customer's card. The broker's balance is reduced by the original credit plus the unreturned Stripe fee.",
    "refunds.kind": "Paid request - no policy yet",
    "refunds.request": "Request #{id} · {amount} {currency} · {broker}",
    "refunds.dates": "Paid {paid} · requested {asked} by {by}",
    "refunds.reason": "Broker's reason",
    "refunds.approve": "Approve full refund",
    "refunds.reject": "Reject",
    "refunds.processing": "Refund sent to Stripe - processing",
    "refunds.failed": "Stripe refund failed: {message}",
    "refunds.approved": "Full refund approved and sent to Stripe.",
    "refunds.rejected": "Refund request rejected.",
    "refunds.failedToast": "The refund action failed.",
    "annulled.count": "Waiting",
    "annulled.countHint": "Annulments sent by employees and not decided yet.",
    "annulled.prices": "Sale prices",
    "annulled.pricesHint": "What the policies in the list were sold for.",
    "annulled.requested": "Sent",
    "annulled.requestedBy": "Sent by",
    "annulled.suggested": "Suggested tax {fee} - the policy is {state}",
    "annulled.inEffect": "already in effect",
    "annulled.notInEffect": "not started yet",
    "annulled.tax": "Annulment tax",
    "annulled.taxHint":
      "Type the amount to keep from the refund - any number, decimals allowed. Empty keeps the suggestion. No fault is always free. Only a broker's tax is kept from the refund; a worker's tax is docked from their salary instead, so the whole price goes back to the customer.",
    "annulled.fault": "At fault",
    "annulled.reason": "Reason for the annulment",
    "annulled.attachments": "Photos and PDFs for this insurance",
    "annulled.attachmentsHint":
      "Every file linked to the policy. Click one to open, print or download it.",
    "annulled.attachmentOpen": "Open, print or download",
    "annulled.attachmentFile": "File",
    "annulled.submit": "Submit decision",
    "annulled.submitting": "Submitting…",
    "annulled.decided": "Annulment decided",
    "annulled.decidedMistake":
      "Annulment decided - {v} added as a mistake to {n}'s payroll",
    "annulled.mistakeNote":
      "The tax is added as a mistake on {n}'s payroll, described by the blanc number.",
    "annulled.mistakePending": "Whose payroll the tax would dock is looked up when you submit.",
    "annulled.mistakeNoPayroll":
      "{n} is not on the payroll, so no mistake is recorded there.",
    "annulled.refund": "Refund",
    "annulled.refundHint": "What goes back to whoever paid the policy.",
    "annulled.cancel": "Refuse",
    "annulled.cancelConfirm":
      "Refuse the annulment of {b}? The policy stays exactly as it is and nothing is charged.",
    "annulled.cancelled": "Annulment request refused",
    refresh: "Refresh",

    // Account tags (Users panel). Only pre-made tags exist; the server owns the
    // list and refuses anything else.
    tags: "Tags",
    "tag.test": "Test",

    // Admin > Diagnostics: the failed requests recorded on every client PC.
    "diag.title": "Client diagnostics",
    "diag.hint":
      "Failed requests recorded on the PCs (403s and the first successful request after them), uploaded as soon as the client can reach the server. They stay here until you delete them.",
    "diag.collect": "Data collection",
    "diag.collectToggle": "Gather client diagnostics",
    "diag.collectHint":
      "Switches data gathering on or off for every PC. While it is off, uploads are answered but nothing is stored: the clients drop their queued reports instead of retrying. Reports already stored stay readable.",
    "diag.collectingOn": "Gathering is on",
    "diag.collectingOff": "Gathering is off - new reports are discarded",
    "diag.refresh": "Refresh",
    "diag.download": "Download JSON",
    "diag.clear": "Delete all",
    "diag.clearConfirm":
      "Delete every stored client report? Download them first if you still need them.",
    "diag.deleted": "Deleted {n} report(s)",
    "diag.empty": "No client reports stored yet.",
    "diag.failures": "Failures",
    "diag.recoveries": "Recoveries",
    "diag.withRequestId": "With request id",
    "diag.total": "Stored reports",
    "diag.clients": "Clients",
    "diag.forbidden": "403",
    "diag.all": "All statuses",
    "diag.only403": "Only 403",
    "diag.status": "Status",
    "diag.kind": "Kind",
    "diag.client": "Client",
    "diag.requestId": "Request id",
    "diag.uploadIp": "Upload IP",
    "diag.captured": "Captured",
    "diag.details": "Report details",
    "diag.serverContext": "How the server sees a request",
    "diag.observedIp": "Observed IP",
    "diag.forwardedFor": "X-Forwarded-For",
    "diag.realIp": "X-Real-IP",
    "diag.proxy": "Trust proxy",
    "diag.authPolicy": "Authentication",
    "diag.rateLimits": "Rate limits",
    "diag.ipAllowList": "IP allow list",
    "diag.polling": "Busiest IP/path in the last minute",
    "diag.recentFailures": "Server-side failures",
    "diag.localQueue": "Local queue on this PC",
    "diag.flushNow": "Upload now",
    "diag.flushed": "Uploaded {n} report(s)",
    "diag.queueEmpty": "Nothing queued on this PC",
    "diag.copied": "Copied",
    "diag.copy": "Copy JSON",
    "diag.noContext": "Server context unavailable",
    "diag.paired": "Paired with",
    "reconcile.title": "Reconcile daily report",
    "reconcile.dropHint": "Drop the daily report (Excel file) here",
    "reconcile.dropHint2": "or click to choose a file",
    "reconcile.noFile": "No file selected",
    "reconcile.run": "Reconcile",
    "reconcile.dbDate": "Check database insurances created from",
    "reconcile.dbDateTo": "to",
    "reconcile.dbDateHint":
      "Used to find insurances that exist in the database but are missing from the file. The range is checked against the day the insurance was entered (its creation date), not against its valid-from date. An empty date leaves that end of the range open; clear both to skip that check.",
    "reconcile.badDate":
      "Please enter a complete date (dd/mm/yyyy) in the date range.",
    "reconcile.checkedRange": "Insurances checked: created between",
    "reconcile.checkedRangeFrom": "Insurances checked: created on or after",
    "reconcile.checkedRangeTo": "Insurances checked: created on or before",
    "reconcile.checkedRangeOff":
      "Creation date not checked: both range dates are empty, so no insurance is flagged as missing from the file.",
    "reconcile.checkedBroker": "Broker",
    "reconcile.brokerHint":
      "Only the insurances of the broker typed here are checked; leave it empty to check every broker.",
    "reconcile.endNote":
      "Valid-until is compared with Starting date + Duration (days); one day either way is the same date, and a report without a term column has its duration read from the two dates.",
    "reconcile.invalidFile": "Please choose an Excel file (.xlsx, .xlsm, etc.)",
    "reconcile.columnsNotFound": "Required columns not found in the file",
    "reconcile.fileRows": "Rows in file",
    "reconcile.matched": "Fully matching",
    "reconcile.missingFromDb": "Missing from database",
    "reconcile.missingFromFile": "Missing from file",
    "reconcile.mismatches": "Partial data mismatch",
    "reconcile.fileValue": "File",
    "reconcile.dbValue": "DB",
    "reconcile.row": "File row",
    "reconcile.allGood": "Everything matches.",
    "reconcile.cardHint": "Click to jump to the matching table",
    "reconcile.col.policy": "Policy number",
    "reconcile.col.blank": "Blank No.",
    "reconcile.col.from": "Starting date",
    "reconcile.col.to": "Valid until",
    "reconcile.col.car": "Car number",
    "reconcile.col.vehicle": "Vehicle type",
    "reconcile.col.duration": "Duration",
    "reconcile.col.price": "Price",
    "reconcile.col.author": "Author",
    "reconcile.col.via": "Created via",
    "reconcile.via.email": "Email",
    "reconcile.via.api": "API",
    "reconcile.via.request": "Broker request",
    "reconcile.via.walkin": "Walk-in",
    "reconcile.hintTitle": "Columns the daily report must have",
    "reconcile.hintIntro":
      "Only the first worksheet is read. The header row may sit anywhere in the first 50 rows, and header names are matched ignoring case, spaces and punctuation. Duration, Price and Vehicle type are optional: a report without those columns is still reconciled. A missing term column is no problem either - while the Duration field is ticked, its value is read from the days between ВАЛИДЕН ОТ and ВАЛИДЕН ДО, and one day either way is the same term.",
    "reconcile.hintRequired":
      "Only the fields ticked under Compare are required: unticking one lets a report without that column reconcile the rest. Duration, Price and Vehicle type stay optional even when ticked: a missing term column is read from the two dates, a missing price column is simply not compared, and a missing vehicle-type column is not compared either.",
    "reconcile.hintField": "Field",
    "reconcile.hintHeaders": "Accepted header names",
    "reconcile.hintComparedWith": "Compared with",
    "reconcile.hintLayouts":
      "Two layouts are accepted - full: НОМЕР НА ПОЛИЦА, НОМЕР НА СТИКЕР, ВАЛИДЕН ОТ, ВАЛИДЕН ДО, ДКН; shift log: № ПОЛИЦА, № БЛАНКА, ДАТА, СРОК, ДКН.",
    "reconcile.hintTerms":
      "Valid until is either the date in ВАЛИДЕН ДО or is calculated from СРОК: 15D = 15 days, 1M = 30, 3M = 90, 1Y = 365. The same СРОК column is compared with the policy's duration - and when the report has no СРОК column, the days from ВАЛИДЕН ОТ to ВАЛИДЕН ДО are compared instead (one day either way is allowed, because the reports print the last valid day). The price column (ЦЕНА, ЗАСТРАХОВАТЕЛНА ПРЕМИЯ, PRICE, …) is compared with the policy's price. Price is compared as a number only - the currency type is never compared. The GF_VEHICLE_TYPE column is compared with the policy's vehicle type: A = automobile (автомобил / otomobil), B = motor, C = bus / truck - the words themselves are accepted too.",
    "reconcile.hintDates":
      "Dates may be real Excel dates or text as 05.10.2026, 05/10/2026 or 2026-10-05. A \"BG/02/FI\" prefix in front of the policy number is ignored.",
    "reconcile.compareFields": "Compare:",
    "reconcile.compareToggleHint":
      "Switch a field off to stop its differences from counting as mismatches. The choice is remembered on this computer.",
    "reconcile.notCompared": "Not compared",

    "nav.brokers": "Brokers",
    "nav.notifications": "Notifications",
    "notif.title": "Notifications to brokers",
    "notif.subtitle":
      "Send one message to the broker accounts - in their client, by email, or both.",
    "notif.compose": "New notification",
    "notif.composeHint":
      "Everyone you pick is stored as a recipient before anything is sent, so nothing can be lost on the way.",
    "notif.fieldTitle": "Title",
    "notif.fieldBody": "Message",
    "notif.fieldChannels": "Send as",
    "notif.fieldRecipients": "Recipients",
    "notif.fieldBrokers": "Brokers",
    "notif.fieldOptions": "Options",
    "notif.fieldPriority": "Priority",
    "notif.fieldExpires": "Valid until (optional)",
    "notif.titlePlaceholder": "e.g. New working hours",
    "notif.bodyPlaceholder": "What the brokers should know...",
    "notif.counter": "{n} / {max} characters",
    "notif.formatHint":
      "Bold, lists and links stay formatted in the email and in the broker's card.",
    "notif.fmtBold": "Bold",
    "notif.fmtItalic": "Italic",
    "notif.fmtUnderline": "Underline",
    "notif.fmtStrike": "Strikethrough",
    "notif.fmtBullets": "Bulleted list",
    "notif.fmtNumbers": "Numbered list",
    "notif.fmtLink": "Insert a link",
    "notif.fmtClear": "Clear formatting",
    "notif.linkTitle": "Insert a link",
    "notif.linkHint":
      "The address the broker should open. The selected words become the link; with nothing selected, the address itself does.",
    "notif.linkInsert": "Insert the link",
    "notif.linkInvalid": "That is not a web address",
    "notif.channelInapp": "In the broker client",
    "notif.channelEmail": "By email to every registered address",
    "notif.channelInappShort": "In the app",
    "notif.channelEmailShort": "Email",
    "notif.categoryAll": "All accounts",
    "notif.categoryAllHint": "Every active login of every broker",
    "notif.categoryPriced": "Accounts that see prices",
    "notif.categoryPricedHint":
      "Logins whose broker works with a price list",
    "notif.categoryOwners": "Owner accounts only",
    "notif.categoryOwnersHint":
      "The owner login of each broker (the one that manages the team)",
    "notif.scopeAll": "All brokers",
    "notif.scopeSelected": "Only the brokers I tick",
    "notif.searchBrokers": "Search by name or code",
    "notif.noBrokers": "No broker matches that search.",
    "notif.selectedCount": "{n} brokers ticked",
    "notif.brokerMeta": "{emails} addresses",
    "notif.brokerCutOff": "cut off",
    "notif.brokerSub": "sub-broker",
    "notif.skipCutOff": "Leave out cut-off brokers",
    "notif.includeSubs": "Include sub-brokers",
    "notif.includeSuspended": "Include suspended accounts",
    "notif.priorityNormal": "Normal",
    "notif.priorityImportant": "Important",
    "notif.important": "important",
    "notif.reach": "Reaches {accounts} accounts · {brokers} brokers · {emails} addresses",
    "notif.reachNone": "Nobody matches these options",
    "notif.reachEmailOnly":
      "No login account matches - the message goes out by email only",
    "notif.reachNoEmail": "None of them has a registered address - untick Email or add one",
    "notif.reachUnknown": "Choosing the recipients...",
    "notif.send": "Send",
    "notif.sent": "Sent: {accounts} accounts, {emails} emails queued",
    "notif.sentEmailOnly": "Sent: {emails} emails queued",
    "notif.confirm":
      "Send this to {accounts} accounts of {brokers} brokers ({emails} emails)? It cannot be taken back.",
    "notif.confirmEmailOnly":
      "Send this to {emails} addresses of {brokers} brokers? No account will see it in the client. It cannot be taken back.",
    "notif.confirmNoReach": "Send this notification now? It cannot be taken back.",
    "notif.confirmTitle": "Send the notification",
    "notif.titleRequired": "The title is required",
    "notif.bodyRequired": "The message is required",
    "notif.channelRequired": "Choose at least one way to send it",
    "notif.brokerRequired": "Tick at least one broker",
    "notif.history": "Sent notifications",
    "notif.historyHint": "Who has read it, and how the emails are doing.",
    "notif.colWhen": "Sent",
    "notif.colTitle": "Title",
    "notif.colChannels": "Sent as",
    "notif.colRead": "Read",
    "notif.colReadHint": "Accounts that opened it, out of the accounts it reached",
    "notif.colEmails": "Emails",
    "notif.emailFailed": "{n} failed",
    "notif.emailPending": "{n} queued",
    "notif.retryEmails": "Retry emails",
    "notif.retryEmailsHint": "Put the failed addresses back in the queue",
    "notif.nothingToRetry": "There is nothing to retry",
    "notif.retryStarted": "{n} addresses are queued again",
    "notif.deleteTitle": "Delete the notification",
    "notif.deleteConfirm":
      "Remove \"{title}\" from the brokers' clients? The record of who received it stays.",
    "notif.deleted": "The notification was removed",
    "notif.historyEmptyTitle": "Nothing sent yet",
    "notif.historyEmptyHint":
      "Notifications you send appear here with their delivery figures.",
    "notif.detailTitle": "Notification",
    "notif.detailAccounts": "Accounts",
    "notif.detailAccount": "Account",
    "notif.detailSeen": "Read at",
    "notif.detailUnread": "not read",
    "notif.detailEmails": "Emails",
    "notif.detailAddress": "Address",
    "notif.detailStatus": "Status",
    "notif.detailSent": "sent",
    "notif.detailFailed": "failed",
    "notif.detailQueued": "queued",
    "notif.detailAttempts": "Attempts",
    "notif.detailError": "Last error",
    "nav.myInsurances": "My insurances",
    "nav.clients": "Clients",
    "nav.profile": "Profile",
    addInsurance: "+ Add Insurance",

    loading: "Loading…",
    noData: "No data.",
    actions: "Actions",
    unknownBranch: "Unknown branch",
    manage: "Manage",
    noUnreadEmails: "No unread emails.",
    unreadEmails: "Unread emails",

    "presence.none": "No workers online",
    "presence.online": "Online",
    "presence.working": "Working",
    "presence.afk": "Away",

    balance: "Balance",
    currentCash: "Current cash",
    currentCashHint:
      "Available cash is the cash actually in the drawer, derived from the policies: the walk-in cash policies of the open shift plus manual increases, minus expenses and hand-overs. Card payments, email payments funded by a broker balance and money handed over by brokers (cash from brokers) are tracked separately. Correcting a policy changes the drawer by exactly its new price - it never leaves a transaction behind.",
    cardBalance: "Card balance",
    users: "Users",
    brokers: "Brokers",
    brokersHint:
      "Row and cell colours: red-tinted row = the broker has no email address; pink balance = the balance is negative; amber-red Inactive pill = fewer than 30 blancs are left. Admins can cut a broker off at any time with the Cut off button, which blocks new insurances for that broker.",
    clients: "Clients",
    movements: "movements",
    admins: "Admins",
    workers: "Workers",

    "role.1": "Admin",
    "role.2": "Worker",
    "role.3": "Client",
    role: "Role",
    status: "Status",

    newUser: "New user",
    newBroker: "New broker",
    branches: "Branches",
    newBranch: "New branch",
    branchName: "Branch name",
    branchEnabled: "Enabled",
    branchDisabled: "Disabled",
    branchCreated: "Branch created",
    branchUpdated: "Branch updated",
    createBranch: "Create branch",
    editBranch: "Edit branch",
    enable: "Enable",
    disable: "Disable",
    brokerName: "Broker",
    mainBroker: "Main broker",
    brokerAllowNegative: "Accept broker requests with negative balance",
    brokerAllowNegativeHint:
      "When off, broker requests that would push the balance below zero are rejected, and emails from brokers with a negative balance are not shown.",
    cutOff: "Cut off",
    brokerCutOff: "Cut off",
    brokerCutOffRestore: "Re-enable",
    brokerCutOffHint: "Block new insurances for this broker",
    brokerCutOffSet: "Broker cut off — new insurances are blocked",
    brokerCutOffRestored: "Broker re-enabled — new insurances are allowed again",
    brokerNameFilterHint: "Type to filter the brokers by name",
    brokerNameFilterClear: "Clear the name filter",
    brokerNameNoMatches: "No brokers match “{q}”.",
    userNameFilterHint: "Type to filter the users by username",
    userNameFilterClear: "Clear the username filter",
    userNameNoMatches: "No users match “{q}”.",
    balanceAsOfDate: "Balance at the end of",
    balanceAsOfHint:
      "Pick a day to see every balance on this tab as it stood when that day ended. Leave the field empty for today's figures.",
    balanceAsOfShowing: "Balances as at the end of {date}.",
    balanceAtDate: "Balance · {date}",
    brokerBalanceAsOfUnsupported:
      "This server cannot show balances for a past day yet — showing today's figures.",
    brokersSubtitle:
      "Balances, blanc batches and payment history. Click a row to open its ledger.",
    brokersSubtitleNoBalance:
      "Blanc batches, last payment and the broker's ID. Top-ups and hand-overs are recorded from this list.",
    brokersStatCount: "Total brokers",
    brokersStatBalance: "Total balance",
    brokersStatPrepaid: "Total prepaid balance",
    brokersStatNegativeTotal: "Total negative balance",
    brokerStatusCutOff: "Cut off",
    brokerStatusNoEmail: "No email",
    brokerNoEmailHint:
      "This broker has no email address on file, so requests from it cannot arrive.",
    brokerInactiveLowHint: "Fewer than 30 blancs are left",
    brokersEmptyTitle: "No brokers yet",
    brokersEmptyHint:
      "Add a broker to hand out blancs and keep its balance and history in one place.",
    // Broker API (machine credentials). The server keeps only the key's hash,
    // so the plaintext is shown once, right after it is issued; a key is refused
    // from any address that is not registered for the broker.
    brokerApiKeys: "API keys",
    brokerApiTitle: "API keys — {name}",
    brokerApiHint:
      "The broker API (v1) lets this broker's own client create insurance and annulment cards with X-Api-Key. The server keeps only a hash, so a new key is shown once. A key is refused from any address that is not registered below.",
    brokerApiKeysList: "Keys",
    brokerApiNoKeys: "No API keys yet.",
    brokerApiKeyLabel: "Key",
    brokerApiKeyLabelPlaceholder: "e.g. Broker server",
    brokerApiKeyScopes: "Scopes",
    brokerApiStatus: "Status",
    brokerApiKeyLastUsed: "Last used",
    brokerApiKeyCreated: "Created",
    brokerApiKeyNeverUsed: "Never used",
    brokerApiKeyRevokedOn: "revoked {date} by {user}",
    brokerApiKeyExpiresOn: "expires {date}",
    brokerApiActive: "Active",
    brokerApiRevoked: "Revoked",
    brokerApiExpired: "Expired",
    brokerApiNewKey: "Issue a new key",
    brokerApiScopesHint:
      "The default scopes are ticked. Express orders and annulment writes have to be granted on purpose.",
    brokerApiExpiresAt: "Expires (optional)",
    brokerApiExpiresHint: "Leave empty for a key that never expires.",
    brokerApiHidePrices: "Hide prices for this key",
    brokerApiHidePricesHint:
      "A client using this key sees no prices, even when the broker itself does.",
    brokerApiIssue: "Issue key",
    brokerApiKeyCreatedToast:
      "API key issued — copy it now, it is not shown again",
    brokerApiRevealTitle: "New API key — shown once",
    brokerApiRevealHint:
      "Copy the key now and hand it to the broker over a safe channel. Only its hash is stored: this plaintext cannot be shown again.",
    brokerApiCopy: "Copy key",
    brokerApiCopied: "Key copied to the clipboard",
    brokerApiCopyFailed: "Could not copy — select the key and copy it by hand",
    brokerApiRevealDismiss: "I have copied it",
    brokerApiRevoke: "Revoke",
    brokerApiRevokeKeyConfirm:
      "Revoke the API key “{key}”? Any client using it is refused immediately.",
    brokerApiRevokedToast: "API key revoked",
    // Editing an existing key: only what it may do changes, never the key
    // itself. Deleting removes the row for good (a revoked key would otherwise
    // sit in the list forever).
    brokerApiEdit: "Edit",
    brokerApiDelete: "Delete",
    brokerApiEditTitle: "Edit key",
    brokerApiEditHint:
      "The key itself stays the same — only what it is allowed to do changes, from its next request on.",
    brokerApiEditScopesHint:
      "Untick what the key no longer needs. A key with no permission is refused — revoke or delete it instead.",
    brokerApiNoScopes: "Tick at least one permission for the key",
    brokerApiSave: "Save",
    brokerApiEditSavedToast: "API key updated",
    brokerApiDeleteKeyConfirm:
      "Delete the API key “{key}” for good? Any client using it is refused immediately and the key cannot be restored.",
    brokerApiDeletedToast: "API key deleted",
    brokerApiIps: "Allowed IP addresses",
    brokerApiIpsHint:
      "Default deny: a key is refused from any address not listed here. The broker's server can call GET /api/broker/v1/ip to see the address our server sees.",
    brokerApiIpsEmpty:
      "No IP addresses registered — every key for this broker is refused.",
    brokerApiIp: "IP",
    brokerApiIpCidr: "IP or CIDR",
    brokerApiIpLabel: "Comment",
    brokerApiIpLabelPlaceholder: "e.g. Broker production server",
    brokerApiIpKey: "Key",
    brokerApiIpKeyAll: "All keys of this broker",
    brokerApiIpAddedAt: "Added",
    brokerApiIpAdd: "Register IP",
    brokerApiIpAdded: "IP address registered",
    brokerApiIpRevokeConfirm:
      "Revoke the registered address {cidr}? Requests from it are refused.",
    brokerApiIpRevokedToast: "Registered IP revoked",
    brokerApiActivity: "Recent API activity",
    brokerApiActivityHint:
      "The newest 100 API requests and refusals for this broker.",
    brokerApiActivityEmpty: "No API activity recorded yet.",
    brokerApiEvent: "Event",
    brokerApiRequest: "Request",
    brokerApiDetail: "Detail",
    brokerApiRetry: "Try again",
    edit: "Edit",
    promote: "Promote",
    suspend: "Suspend",
    delete: "Delete",
    save: "Save",
    saveChanges: "Save changes",
    createUser: "Create user",
    newRole: "New role",
    setBalance: "Set balance",

    increase: "Increase",
    reduce: "Reduce",
    expense: "Expense",
    handOver: "Hand over",
    handedTo: "Received by",
    handedToPlaceholder: "Name of the person who took the money",
    resetTo0: "End shift",
    amount: "Amount",
    reason: "Reason",
    type: "Type",
    user: "User",
    created: "Created",
    transactions: "Transactions",
    transactionPolicyCash: "Walk-in cash",
    transactionPolicyCard: "Walk-in card",
    transactionPolicyBroker: "Broker policy",
    cashInsurances: "Walk-in cash insurances",
    cashInsurancesHint:
      "Walk-in policies paid in cash at this branch on the selected day. The Available cash card opens this list.",

    bankAccount: "Bank account",
    bankAccountHint:
      "The company bank account: the cash kept at the end of each shift plus the manual cash increases to brokers (booked at 00:00 the next day), minus what was handed over from the bank. Only admins see it. It starts fresh every month; older months stay in the history.",
    bankMonthLabel: "Month: {month}",
    bankAccountMonth: "Bank account — {month}",
    bankBalance: "Bank balance",
    bankCashKept: "Available cash at shift end",
    bankCashKeptHint:
      "The cash kept when each shift was ended, across every branch.",
    bankBrokerIncreases: "Manual cash increases to brokers",
    bankBrokerIncreasesHint:
      "Manual top-ups of a broker balance that carry a branch. A day's increases reach the bank at 00:00 the next day.",
    bankHandedOver: "Handed over from the bank",
    bankHandedOverHint:
      "Money handed out of the company bank account this month.",
    bankHandOver: "Hand over from bank",
    bankHandoverRecorded: "Bank hand-over recorded",
    bankHandovers: "Bank hand-overs",
    bankHistory: "Monthly history",
    bankMonth: "Month",
    bankClosingBalance: "Closing balance",
    annulments: "Annulments",
    active: "Active",
    resets: "Resets",
    back: "Back",
    previous: "Previous",
    next: "Next",
    pageOf: "Page {page} of {total}",
    brokerHistory: "Balance history",
    brokerHistoryBalanceHint:
      "The broker's balance at the end of the shown range - the same figure the Brokers tab shows, rebuilt from the broker's insurances and the payments it made. Pick a date to see the balance on that day; the history goes all the way back to the first movement.",
    startingBalance: "Starting balance",
    startingBalanceNotSet: "Not set",
    startingBalanceDate: "Starting balance date",
    startingBalanceHint:
      "The broker's balance before the first insurance was created. It is the base of the broker's balance, which the server rebuilds from this figure, all of its insurances (an annulled one at its annulment tax only when the broker paid it) and all of the payments it made (top-ups, hand-overs and paid bills) after every change.",
    startingBalanceSaved:
      "Starting balance saved — the broker balance has been recalculated",
    increaseDate: "Date and time of the increase",
    increaseDateHint:
      "Pick the day and the time (24-hour clock) the broker handed the money over. An earlier day is allowed: that day's reports and the branch's Cash from brokers then include it.",
    expenseDate: "Date and time of the expense",
    handoverDate: "Date and time of the hand-over",
    handoverDateHint:
      "Pick the day and the time (24-hour clock) the money changed hands. An earlier day is allowed. Only an admin can change the date and time of a hand-over.",
    balanceAtDayEnd: "Balance at the end of the day",
    balanceAtDayEndHint:
      "The broker's balance when the shown day ended: the starting balance plus every payment, minus every insurance up to that moment.",
    balanceAfter: "Balance after",
    netChange: "Change",
    total: "Total",
    "movement.policy": "Policy",
    "movement.annulment": "Annulment",
    "movement.deletion": "Deletion",
    "movement.price_change": "Price change",
    "movement.increase": "Increase",
    "movement.reduce": "Reduce",
    "movement.adjust": "Adjustment",
    "movement.handover": "Hand over",
    myProfile: "My Profile",
    myInsurances: "My Insurances",

    author: "Author",
    date: "Date",
    dateTo: "To",
    dateRangeOrder: "The end of the period cannot be before its start.",
    previousDay: "Previous day ({date})",
    nextDay: "Next day ({date})",
    load: "Load",
    clear: "Clear",
    searchCriteriaRequired:
      "Enter at least one search criteria (author, date, policy number, blank number, car number, broker, broker ID, payment or annulled)",
    searching: "Searching…",
    searchFound: "Found {n} insurances.",
    searchNoResults: "No insurances found.",
    searchUnchanged: "Search complete — results unchanged.",
    blankNo: "Blank No.",
    client: "Client",
    price: "Price",
    currency: "Currency",
    payment: "Payment",
    broker: "Broker",
    brokerId: "ID",
    brokerIdFilter: "Broker ID",
    policyNumber: "Policy number",
    carNumber: "Car number",
    exportExcel: "Export Excel",
    rowNo: "No.",
    close: "Close",
    // Themed confirmation dialog (see appConfirm below), used everywhere the
    // app used to call the native window.confirm().
    confirmTitle: "Please confirm",
    confirmOk: "Confirm",
    confirmCancel: "Cancel",
    // A notice (appAlert) has one button: there is no question to cancel.
    alertOk: "OK",
    editInsurance: "Edit insurance",
    insuranceUpdated: "Insurance updated",
    userUpdated: "User updated",
  // Setting a password (admin > Users) and the brokers' password-change requests.
  setPassword: "Set password",
  newPassword: "New password",
  confirmPassword: "Confirm password",
  passwordMismatch: "The two passwords are not the same",
  userPasswordSet: "Password set for {u}",
  "passwordRequests.requested": "Requested",
  "passwordRequests.approve": "Approve",
  "passwordRequests.reject": "Reject",
  "passwordRequests.hint": "{n} password change request(s) waiting for approval.",
  "passwordRequests.empty": "No password change requests.",
  "passwordRequests.approvedToast": "Password request approved for {u}",
  "passwordRequests.rejectedToast": "Password request rejected for {u}",
  "passwordRequests.rejectConfirm":
    "Reject the password change request of {u}?",
  // Users panel: a self-registered broker account waits for approval, and the
  // broker it typed has to exist already (approval links, it never creates).
  approveUser: "Approve",
  userApproved: "Approved and linked to {broker}",
  brokerOwner: "Owner account",
  requestedBroker: "Requested broker",
  requestedBrokerNoMatch: "no such broker — create it first",
    userRoleUpdated: "User role updated",
    userSuspended: "User suspended",
    userDeleted: "User deleted",
    userRestored: "User restored",
    deleteUserConfirm:
      "Delete user {u}? The account is kept in the database and an admin can restore it, but it can no longer sign in.",
    restoreUserConfirm:
      "Restore user {u}? The account can sign in and will appear in the users list again.",
    deletedUsers: "Deleted users",
    userCreated: "User {u} created",
    registrationFailed: "Registration failed",
    currentCashIncreased: "Current cash increased",
    currentCashReduced: "Current cash reduced",
    cashHandedOver: "Cash handed over",
    recordExpense: "Record an expense",
    handOverCash: "Hand over cash",
    handoverStats: "Hand over statistics",
    handoverStatsHint:
      "Money handed to a person and not yet back in a drawer, the branch's cash from brokers or the company bank. The figures cover every branch and every broker; the list under the day picker names the branch of each hand-over of that day.",
    handoverGroupHandedOver: "Handed over",
    handoverGroupReturns: "Returns and undos",
    handoverGroupOutstanding: "Still handed over",
    handedOverFromDrawer: "From office drawer",
    handedOverFromDrawerHint:
      "Cash hand-overs recorded with the Hand over button that were taken out of the branch's current cash.",
    handoverPool: "Take the money from",
    handoverPoolDrawer: "Current cash (office drawer)",
    handoverPoolBroker: "Cash from brokers",
    handoverPoolDrawerShort: "Drawer",
    handoverPoolBrokerShort: "Cash from brokers",
    handedOverFromBrokerCash: "From cash from brokers",
    handedOverFromBrokerCashHint:
      "Hand-overs recorded with the Hand over button that were taken out of the branch's Cash from brokers (money the brokers handed over, kept apart from the drawer).",
    returnedToBrokerCash: "Returned to cash from brokers",
    returnedToBrokerCashHint:
      "Undone hand-overs whose money went back into the branch's Cash from brokers.",
    handoverBrokerCashOutstanding: "Cash from brokers still handed over",
    handoverBrokerCashOutstandingHint:
      "Live hand-overs taken from Cash from brokers, minus the amounts already returned to it or to the bank.",
    handoverReturnedToBrokerCash: "Returned to the cash from brokers",
    undoHandoverBrokerCash:
      "Cash from brokers (back into the broker money)",
    handedOverFromBrokerBalance: "From broker balance",
    handedOverFromBrokerBalanceHint:
      "Broker hand-overs recorded in a broker's balance history (the broker paid the owner directly).",
    returnedToDrawer: "Returned to office drawer",
    returnedToDrawerHint:
      "Undone hand-overs whose money was put back into a branch's available cash.",
    returnedToBank: "Returned to company bank account",
    returnedToBankHint:
      "Undone hand-overs sent straight to the company bank; no drawer was touched.",
    handoverUndone: "Undone hand-overs",
    handoverUndoneHint:
      "Hand-over entries deleted from their ledger (cash and broker balance). Their money was already reversed.",
    handoverCashOutstanding: "Cash still handed over",
    handoverCashOutstandingHint:
      "Live hand-overs taken from the office drawer, minus the amounts already returned to the drawer or the bank.",
    handoverBalanceOutstanding: "Broker balance still handed over",
    handoverBalanceOutstandingHint:
      "Live broker hand-overs. They are undone from the broker's balance history.",
    handedOverCashSection: "Handed over cash",
    handedOverCashDayHint:
      "Only the hand-overs recorded on the picked day are listed. Pick another day to see (or undo) an older one.",
    handoverReturn: "Returned hand over",
    handoverReturnedAmount: "Returned",
    handoverRemaining: "Remaining",
    undoHandover: "Undo hand over",
    undoHandoverTitle: "Undo hand over #{i}",
    undoHandoverDestination: "Where the money goes",
    undoHandoverDrawer: "Office drawer (increases available cash)",
    undoHandoverBank: "Company bank account (no drawer change)",
    undoHandoverReason: "Note (optional)",
    undoHandoverSubmit: "Return money",
    handoverReturnedToDrawer: "Returned to the office drawer",
    handoverReturnedToBank: "Returned to the company bank account",
    expenseRecorded: "Expense recorded",
    currentCashReset: "Current cash, card balance and cash from brokers reset",
    documentArchiveDone: "Archived {files} document(s) to {folder}",
    transactionUpdated: "Transaction updated",
    editTransaction: "Edit transaction",
    deleteTransaction: "Delete transaction",
    deleteTransactionConfirm:
      "Delete transaction #{i} ({t} {a} {c} - {r})? It is kept in the database but hidden from the ledger, and its money is reversed on the drawer.",
    transactionDeleted: "Transaction deleted",
    resetConfirm:
      "Reset this branch's current cash and card balance to 0? The cash from brokers of the period is recorded as kept and a new period starts.",
    fixShift: "Fix forgotten shift",
    fixShiftTitle: "Close a forgotten shift",
    fixShiftHint:
      "The shift closes at the end of the selected day (23:59:59, midnight). The cash drawer, the card balance and Cash from Brokers are split from their movement times: the amount each held at midnight is recorded as the closed shift, and everything recorded after midnight — today's insurances included — stays in the live balances.",
    fixShiftDate: "Shift date",
    fixShiftSubmit: "Close shift at midnight",
    fixShiftConfirm:
      "Close the shift of {date} at {cutoff}?\n\nKept by the closed shift:\nCash: {keptCash}\nCard: {keptCard}\nCash from brokers: {keptBroker}\n\nStays in the live balances:\nCash: {remainCash}\nCard: {remainCard}\nCash from brokers: {remainBroker}",
    fixShiftDone:
      "Shift of {date} closed at midnight — kept {keptCash} cash, {keptCard} card, {keptBroker} broker cash",
    fixShiftInvalid: "Enter a valid shift date.",
    fixShiftFuture: "The shift end must be in the past.",
    fixShiftAlreadyClosed:
      "A shift has already been closed at or after this cutoff. Use the normal End shift instead.",
    fixShiftCashBelow:
      "Today's cash is below the midnight balance for {currency}. Nothing was changed — use the normal End shift.",
    fixShiftCutoffNegative:
      "The cash balance at the cutoff is negative for {currency}. Nothing was changed.",
    fixShiftBrokerBelow:
      "Cash from brokers is below the midnight balance for {currency}. Nothing was changed.",
    shiftMissedWarning:
      "No End shift is recorded for {date}. If an employee forgot to finish that shift, close it now so the day's report is correct.",
    "shiftReminder.title": "Shift ends in 5 minutes",
    "shiftReminder.body":
      "Remember to finish your shift before midnight: open Current cash and press “End shift”.",
    "shiftReminder.remaining": "Time until midnight: {time}",
    "shiftReminder.overdue":
      "Midnight has passed — please finish last night's shift now.",
    "shiftReminder.endShift": "Finish shift",
    "shiftReminder.dismiss": "Dismiss",
    "shiftReminder.leaveFormConfirm":
      "Leave this page? Anything not saved on the insurance form will be lost. Open Current cash to finish the shift?",
    brokerBalanceIncreased: "Broker balance increased",
    brokerBalanceReduced: "Broker balance reduced",
    brokerHandoverRecorded: "Hand over recorded",
    brokerCreated: "Broker created",
    brokerUpdated: "Broker updated",
    brokerDeleted: "Broker deleted",
    brokerRestored: "Broker restored",
    deleteBrokerConfirm:
      "Delete broker {b}? It is kept in the database and an admin can restore it, but it disappears from the lists and its emails are no longer shown. Its balance, blancs and policies are untouched.",
    restoreBrokerConfirm:
      "Restore broker {b}? It will appear in the lists again with the balance and blancs it kept.",
    deletedBrokers: "Deleted brokers",
    editMovement: "Edit movement",
    deleteMovement: "Delete movement",
    movementUpdated: "Movement updated",
    movementDeleted: "Movement deleted",
    movementRestored: "Movement restored",
    deletedMovements: "Deleted movements",
    retiredTag: "Retired",
    retiredTagHint:
      "A retired reduce/adjust row. It is kept as history only and does not count towards the broker's balance; deleting it leaves the balance unchanged.",
    retiredMovementNote:
      "Retired rows (reduce/adjust) are listed for history but are not included in the total or the balance. Delete them if they are no longer needed.",
    deleteMovementConfirm:
      "Hide this balance movement? It is kept in the database and can be restored; its amount is added back to the broker's balance.",
    deleteRetiredMovementConfirm:
      "Hide this retired movement? It is kept in the database and can be restored. It does not count towards the balance, so the broker's balance stays unchanged.",
    restoreMovementConfirm:
      "Restore this balance movement? Its amount is applied to the broker's balance again.",
    restoreRetiredMovementConfirm:
      "Restore this retired movement? It will be listed again but still does not count towards the broker's balance.",
    exportFailed: "Export failed",
    balanceUpdated: "Balance updated",
    settingSaved: "Setting saved",
    setBalanceFor: "Set balance for",
    deleteConfirm: "Delete",
    emailClaimed: "This email was already opened by another worker",
    emailConnUnavailable: "Email connection unavailable",
    emailClaimTimeout: "The server did not respond. Please try again.",
    emailSendFailed: "Failed to send email",
    emailReplyQueued:
      "Insurance saved. The email with its files is being re-tried automatically",
    emailReplyQueuedTo:
      "Insurance saved. The email with its files to {email} is being re-tried automatically",
    emailReplyFailed: "Insurance saved, but the email with its files could not be sent",
    emailReplyFailedTo:
      "Insurance saved, but the email with its files to {email} could not be sent",
    name: "Name",
    rangeStart: "Range start",
    rangeEnd: "Range end",
    inactive: "Inactive",
    blancBatches: "Blanc batches",
    addBatch: "+ Add batch",
    blancCount: "Blancs",
    blancUsed: "Used",
    blancSummary: "{t} blancs in all batches · {u} used · {i} inactive",
    deleteBatchConfirm: "Delete blanc batch {s}–{e}?",
    batchAdded: "Blanc batch added",
    batchUpdated: "Blanc batch updated",
    batchDeleted: "Blanc batch deleted",
    autoBatchHint:
      "Added automatically: this blanc was outside the broker's batches",
    kept: "Kept",
    cardPayments: "Card payments",
    paymentType: "Payment method",
    "payment.Cash": "Cash",
    "payment.Card": "Card",
    "payment.Broker": "Broker balance",
    "payment.cardCash": "Card + cash",
    clearBalance: "Clear balance",
    clearCardBalanceConfirm:
      "Clear the card balance to 0? This will record the kept amount.",
    cardBalanceCleared: "Card balance cleared",
    cardBalanceTotal: "Card balance (all branches)",
    cashFromBrokers: "Cash from brokers",
    cashFromBrokersHint:
      "Money brokers handed over at this branch on the picked day (top-ups of their balance). A top-up counts on the date and time entered when it was recorded - a historical correction stays on its own day, never on the day it was typed in.",
    unassignedBranch: "(no branch)",

    dailyReport: "Daily report",
    drawers: "Drawers",
    insuranceNumberStatistics: "Insurance number statistics",
    insuranceMoneyStatistics: "Insurance money statistics",
    manualBrokerIncreases: "Manual cash increases to brokers balance",
    manualBrokerIncreasesHint:
      "Money brokers handed over on this day (manual top-ups of a broker balance). Refunds of annulled insurances are not counted.",
    balanceFromBrokerInsurances: "Balance from broker insurances",
    balanceFromBrokerInsurancesHint:
      "Money funded from a broker's balance by the policies created on this day.",
    balanceFromWalkInsCash: "Balance from walk-ins cash",
    balanceFromWalkInsCashHint:
      "The price of the walk-in policies paid in cash on this day (an annulled one counts with the annulment fee only when a broker paid it - a fee charged to an employee comes off the salary, so it never shows up as cash here).",
    balanceFromWalkInsCard: "Balance from walk-ins card",
    balanceFromWalkInsCardHint:
      "The prices of all walk-in policies paid by card on this day, added together.",
    lastPayment: "Last payment",
    totalInsurances: "Total insurances",
    brokerInsurances: "Broker insurances",
    walkInInsurances: "Walk-in insurances",
    totalDailyBalance: "Total daily balance",
    totalDailyBalanceHint:
      "The price of every insurance created on this day, whatever the payment type - cash, card or a broker's balance. It is the sum of the three figures below.",
    availableCash: "Available cash",
    availableCashBranch: "Available cash ({branch})",
    availableCashHint:
      "The branch's cash of the selected day: its walk-in cash policies plus manual increases, minus expenses and hand-overs. Today shows the live drawer, carried over from the last shift close. A day that is already over shows what that day's shift brought into the drawer, so its own \"End shift\" does not blank it. Walking the dates back shows how much cash each day had.",
    countryWideInsurances: "Country-wide insurances",
    countryWideInsurancesHint:
      "The range of policy numbers issued in the country on this day: the highest number minus the lowest. Only border insurances count - medical and civil liability policies are left out. The policies listed below set the ends of that range, so a mistyped or out-of-series number at either end changes the figure. Click a policy number to copy it.",
    countryWideFromPolicy: "From policy",
    countryWideToPolicy: "To policy",
    countryWideSinglePolicy: "Only policy",
    countryWideCopyPolicyHint: "Click to copy the policy number",
    countryWidePolicyCopied: "Policy number copied",
    countryWidePolicyCopyFailed: "Could not copy the policy number",
    cardPaymentsHint:
      "Card payments collected at this branch on this day.",
    cardBalanceHint:
      "The prices of this branch's walk-in card insurances created on the selected day, added together (an annulled one counts at the price it was sold for). This is the same money as “Balance from walk-ins card” in the Daily report, and the card opens that list.",
    cardInsurances: "Walk-in card insurances",
    cardInsurancesHint:
      "Walk-in policies paid by card at this branch on the selected day. The Card balance card shows their total and opens this list.",
    brokerBalanceTotal: "Broker balance total",
    brokerBalanceTotalHint:
      "Money funded from a broker's balance at this branch on this day (email policies).",
    totalCashFromBrokers: "Total cash from brokers",
    totalCashFromBrokersHint:
      "Money brokers handed over on this day (broker balance top-ups). Refunds of annulled insurances are not counted.",
    transactionsCashFromBrokers: "Transactions cash from brokers",
    brokerCashTransactionsHint:
      "Manual broker balance top-ups received at this branch on the selected day, and the hand-overs taken out of that money, plus the salaries paid out of it (they are subtracted, so the rows add up to the \"Cash from brokers\" card above). A top-up counts on the date entered when it was recorded, so a historical correction appears on its own day, not on the day it was typed in.",

    expenses: "Expenses",
    totalExpenses: "Total expenses",
    expensesHint:
      "Money spent from this branch on this day (the entries recorded with the “Expense” button). A salary paid from the bank account or from cash from brokers is counted here too, even though no drawer was touched. Refunds of annulled or deleted insurances reduce the drawer too, but they are policy movements, not money the branch spent, so they are not counted here. Cash handed over to a person (the “Hand over” button) is not counted either: it left the drawer, but the branch did not spend it.",
    dayHandovers: "Hand-overs",
    dayHandoversHint:
      "Money handed to a person out of this branch's drawer on the picked day (the entries recorded with the “Hand over” button). It left the drawer, but it is not an expense or a sale; the individual hand-overs are listed in the Handed over cash section below. A hand-over taken from Cash from brokers is listed with that money instead, under Cash from brokers.",

    annul: "Annul",
    annulled: "Annulled",
    annulPayer: "Fee paid by",
    "annul.payer.broker": "Broker",
    "annul.payer.worker": "Worker",
    "annul.payer.client": "Client - partial refund, client pays fees",
    "annul.payer.none": "No fault",
    annulNoFault: "No fault: no fee, the full price is refunded.",
    annulInEffect: "The policy is already in effect: suggested fee 9.",
    annulNotInEffect: "The policy has not started yet: suggested fee 1.",
    annulFeeKept:
      "The policy already has its fee - change it only if it should be different.",
    annulFee: "Fee",
    annulRefund: "Refund",
    annulFeeNote:
      "The fee is typed by hand: 1 (not started yet) or 9 (already in effect) is only a suggestion - type the amount you actually charge. No fault: no fee. Only a broker's fee is kept from the refund: a fee charged to a worker is docked from their salary, so the whole price goes back and no cash is kept.",
    annulFeeSetNote:
      "The fee you leave here is stored exactly as shown, and a later correction (start date, car number...) never changes it.",
    annulFeeInvalid: "Fee must be a non-negative number.",
    annulConfirmTitle: "Annul insurance",
    annulSubmit: "Annul insurance",
    insuranceAnnulled: "Insurance annulled",
    alreadyAnnulled: "Already annulled",
    // A worker cannot decide the tax or the fault: their annulment is a request
    // an admin decides in the Annulled tab.
    annulRequestHint:
      "The annulment tax and who is at fault are decided by an admin, so nothing is refunded yet. The tax of an employee-fault annulment is added to the payroll as a mistake, described by the blanc number.",
    annulRequestSubmit: "Send to the admins",
    annulRequestSubmitted: "Insurance sent for the annulment decision",

    deleted: "Deleted",
    deletedBy: "Deleted by",
    includeDeleted: "Include deleted",
    annulledFilter: "Annulled",
    totalIncludingAnnulled: "Total (including annulled tax)",
    deleteInsuranceConfirm: "Delete insurance {b}? It will be kept in the database but hidden from lists and reports.",
    deleteInsurance: "Delete insurance",
    insuranceDeleted: "Insurance deleted",
    restore: "Restore",
    restoreInsuranceConfirm: "Restore insurance {b}? Its money and broker balance will be reapplied and it will reappear in lists and reports.",
    insuranceRestored: "Insurance restored",

    "add.back": "← Dashboard",

    "add.title": "Add Insurance",
    "addAdmin.title": "Add Insurance (admin)",
    "addAdmin.creationDate": "Creation date",
    "addAdmin.creationDateRequired": "Creation date is required",
    "addAdmin.broker": "Broker",
    "addAdmin.brokerNone": "— No broker (walk-in) —",
    "addAdmin.brokerNote":
      "Paid from the selected broker's balance. The broker balance will be reduced for the chosen creation date.",
    "addAdmin.brokersLoadFailed": "Failed to load the broker list",
    "add.policyNumber": "Policy number",
    "add.blancNumber": "Blank number",
    "add.carNumber": "Car number",
    "add.carNumberRequired": "Car number is required",
    "add.policyNumberRequired": "Policy number is required",
    "add.blancNumberRequired": "Blank number is required",
    "add.policyNumberLength": "Policy number must be exactly 8 characters",
    "add.blancNumberLength": "Blank number must be exactly 6 characters",
    // Shown before the save when a number is already stored on another policy
    // (see findUsedInsuranceNumbers in this file).
    "add.blancNumberInUse":
      "Blank number {n} is already used by a saved insurance",
    "add.policyNumberInUse":
      "Policy number {n} is already used by a saved insurance",
    "add.duration": "Duration",
    "add.branch": "Branch",
    "add.vehicleType": "Vehicle type",
    "add.kind": "Insurance kind",
    // The kinds (products) an insurance can be. The list itself lives on the
    // server (Requests/InsuranceKinds.js, served by GET /insurance-kinds).
    "kind.border": "Border insurance",
    "kind.medical": "Medical insurance",
    "kind.civil": "Civil liability",
    "kind.hollow": "Hollow insurance",
    "add.startDate": "Starting date",
    "add.startDateRequired": "Starting date is required",
    "add.price": "Price",
    "add.manualPrice": "Price (entered by hand)",
    "add.manualPriceHint":
      "Medical insurance and civil liability are not priced from the tariff grid - type the price in. The numbers and the starting date may be left empty for them.",
    "add.manualPriceRequired": "Type the price of this insurance",
    "add.hollowHint":
      "A hollow insurance records only the used blanc (and the broker, when the blanc is theirs) - no price, no duration and no numbers. With a broker selected the blanc counts as used by that broker.",
    "add.priceUnavailable":
      "There is no tariff for this vehicle type and duration - the policy cannot be saved.",
    "add.priceLoading": "The price is still loading - try again in a moment.",
    "add.currency": "Currency",
    "add.cash": "In cash",
    "add.nonTurk": "Non-Turk (+5 €)",
    "add.cardFee": "Card payment fee (+2 €)",
    "add.expressFee": "Express fee",
    "add.paidFromBroker":
      "Paid from the broker's balance (email policies cannot be paid in cash or by card).",
    "add.submit": "Save",
    "add.clear": "Clear",
    "add.clearConfirm": "Clear the form? All entered data and attached files will be lost.",
    "add.saved": "Insurance saved",
    "add.savedTitle": "Insurance saved",
    "add.savedBody":
      "Policy {n} was saved. You are being taken back to the email cards.",
    "add.autoSaveTitle": "Finishing the policy",
    "add.autoSaveWaitingPdf": "Waiting for the two PDFs from Bulins…",
    "add.autoSaveWaitingPrice": "Loading the tariff…",
    "add.autoSaveSaving": "Saving the policy…",
    "add.autoSaved": "Policy {n} saved (cash).",
    "add.autoSaveNoFacts":
      "The policy period or the vehicle type could not be read from Bulins. Check them and press Save.",
    "add.autoSaveNoPrice":
      "There is no tariff for this period and vehicle type. Check them and press Save.",
    "add.autoSaveTimeout":
      "The two PDFs did not arrive in time. Check the numbers and press Save.",
    "add.autoSaveManual": "Finish it myself",
    "add.stillSaving":
      "The server is still saving the policy - it will appear in the list in a moment. You can continue with the next one.",
    "add.blancOutsideBatchesConfirm":
      "This blank number is not in any of the broker's blank batches. Create the insurance anyway? The blank will be added to the broker's batches and shown in pink.",
    "add.blancOfficeConfirm":
      "This blank number belongs to our office's blank batches. Use it for this broker anyway?",
    "add.dropArea": "Drop files here",
    "add.dropAreaHint": "or click to choose files",
    "add.attachedFiles": "Attached files",
    "add.removeFile": "Remove",
    "add.printFile": "Print",
    "add.printSuccess": "Sent to printer",
    "add.printFailed": "Printing failed",
    "add.printFailedHint": "open the file and print it from there",
    // Right-click menu of an attachment: it opens in its own window and/or is
    // printed. `print` is the window toolbar's reprint button.
    "attachments.openWindow": "Open in a new window",
    "attachments.openWindowAndPrint": "Open in a new window & print",
    "attachments.openExternal": "Open with the default app",
    "attachments.windowFailed": "The attachment window could not be opened.",
    "viewer.fit": "Fit",
    "viewer.resetZoom": "Reset zoom",
    "viewer.zoomIn": "Zoom in",
    "viewer.zoomOut": "Zoom out",
    "viewer.rotateLeft": "Rotate left",
    "viewer.rotateRight": "Rotate right",
    "viewer.print": "Print",
    "add.reply": "Reply",
    "add.replyPlaceholder": "Type your reply…",
    "add.replyButton": "Send reply",
    "add.replyConfirm": "Send this reply to the original sender?",
    "add.replySent": "Reply sent",
    "add.replyEmpty": "Type a reply first",
    "add.attachmentsRequired":
      "Attach at least one file before saving an email policy. The return email cannot be sent without attachments.",
    "add.replyFailed": "Insurance saved, but the return email failed: {e}",
    "add.desktopPdfAttached": "Policy PDF attached from the Desktop.",

    // Picking and printing the certificate before Bulins opens, and the panel
    // that shows what a scan (or a request) typed into the portal.
    "pickCert.title": "Choose the registration certificate",
    "pickCert.hint":
      "Look at the broker's files and reply if something is wrong. Click the registration certificate to open it, then press the blue Print button in the viewer: it marks the file as the certificate, prints it and opens Bulins.",
    "pickCert.zoomHint":
      "Click a file to open it: pictures open in the viewer (zoom and print), other files in their own program.",
    "pickCert.selected": "Chosen: {name}",
    "pickCert.chosen": "✓ Certificate",
    "pickCert.pickFirst":
      "Click an attachment first, then the blue Print button in its viewer.",
    "pickCert.open": "Open",
    "pickCert.loading": "loading…",
    "pickCert.ready": "ready",
    "pickCert.unavailable": "This file could not be loaded. Try again.",
    "pickCert.checking": "Reading the file…",
    "pickCert.printing": "Printing the certificate…",
    "pickCert.printFailed":
      "The certificate was not printed. Check the printer and try again.",
    "pickCert.notPrinted": "Printing was cancelled. Print the certificate to continue.",
    "pickCert.opening": "Opening Bulins…",
    "pickCert.printOpen": "Print certificate & open Bulins",
    "pickCert.openWithoutPrint": "Open Bulins without printing",
    // Shown instead of the usual hint while the admin's "skip printing" switch
    // is on: nothing is printed, the blue button just opens Bulins.
    "pickCert.skipPrintHint":
      "Printing is skipped on this computer: click the file, then the blue button to open Bulins without printing.",
    "pickCert.fillMyself": "Fill it in myself",
    "pickCert.windowTitle": "Registration certificate",
    "bulinsScan.title": "From the scan",
    "bulinsScan.requestTitle": "From the request",
    "bulinsScan.infoTitle": "Info",
    "bulinsScan.valuesTitle": "Values typed into the portal",
    "bulinsScan.fillAgain": "Fill again",
    "bulinsScan.clear": "Clear filled",
    "bulinsScan.hide": "Hide info",
    "bulinsScan.show": "Show info",
    "bulinsScan.prev": "Previous page",
    "bulinsScan.next": "Next page",
    "bulinsScan.saved": "Policy saved",
    "bulinsScan.complete": "Mark as completed",
    "bulinsScan.completeHint": "Downloaded PDFs: {n}/2",
    "bulinsScan.completeReady": "Both PDFs are downloaded",
    "bulinsScan.completeWaiting": "Download the two PDFs first",
    "bulinsScan.charge": "To charge",
    "bulinsScan.chargeUnavailable": "—",
    "bulinsScan.cardFee": "includes +2 € card fee",
    // The visit's errors (the portal page's error box and the form's list).
    "bulins.errorsTitle": "Bulins errors",
    "bulins.errorHint":
      "An error from Bulins is still unresolved: saving asks for confirmation first.",
    "bulins.errorCopy": "Copy",
    "bulins.errorCopied": "Copied",
    "bulins.errorDismiss": "Dismiss",
    "bulins.errorConfirmTitle": "Bulins error",
    "bulins.errorConfirm":
      "There is an unresolved Bulins error:\n\n{e}\n\nAre you sure you want to save the policy with the error unresolved?",
    "bulins.errorSaveAnyway": "Yes, save anyway",
    "bulins.noPolicyNumber":
      "The Bulins site saved the policy, but no policy number came from it. Check the policy on the site and enter the number.",
    // The way back to the portal from the add-insurance form, and the names of
    // the values the portal lists that the request form has no label for.
    "add.openBulins": "Bulins →",
    "add.openBulinsHint":
      "Open the Bulins form again over this page. What you typed here is typed there, and the policy it makes fills the empty fields.",
    // The Settings tab's switch that turns the portal step on and off for this
    // computer (see settingsView in WorkPage.js). While it is off a policy
    // is saved in the in-app form and never entered into Bulins.
    "bulinsToggle.on": "Bulins: on",
    "bulinsToggle.off": "Bulins: off",
    "bulinsToggle.hint":
      "On: a policy is typed into the Bulins portal first. Off: the in-app form saves the insurance without entering it into Bulins.",
    "bulinsToggle.savedOn": "Bulins form is on",
    "bulinsToggle.savedOff": "Bulins form is off",
    // The Settings tab (admins and employees), which owns the switch above.
    "settings.intro": "Preferences for this computer. They are kept on this PC only.",
    "settings.passwordTitle": "Change password",
    "settings.passwordHint":
      "Your own account password. After the change every other session of this account is signed out.",
    "settings.currentPassword": "Current password",
    "settings.passwordRequired": "Enter the current and the new password",
    "settings.passwordChanged": "Password changed",
    "settings.changePassword": "Change password",
    "settings.bulins": "Type policies into the Bulins form",
    "settings.bulinsHint":
      "On: a policy is typed into the Bulins portal first, and the app only saves the result. Off: every policy is saved in the app's own form without entering it into Bulins.",
    // The Settings tab's admin-only Autonomous mode (kiosk on a second monitor).
    "settings.autonomous": "Autonomous mode",
    "settings.autonomousHint":
      "On: a self-service touch screen on its own monitor runs a walk-in insurance by itself - a scan opens the Bulins form in touch mode, the customer confirms the details, and the policy is printed and saved automatically. Admins only.",
    "autonomous.toggle": "Turn on Autonomous mode",
    "autonomous.toggleHint":
      "Runs the walk-in insurance on the kiosk screen: a scan opens a touch-friendly Bulins form, fills it from the scan, and prints and saves the policy automatically.",
    "autonomous.on": "Autonomous: on",
    "autonomous.off": "Autonomous: off",
    "autonomous.savedOn": "Autonomous mode is on",
    "autonomous.savedOff": "Autonomous mode is off",
    "settings.autonomousDisplay": "Screen for Autonomous mode",
    "settings.autonomousDisplayHint":
      "Which monitor shows the kiosk. Automatic picks the second monitor when one is connected, otherwise the primary one.",
    "settings.autonomousDisplayAuto": "Automatic (second monitor)",
    "settings.autonomousDisplaySaved": "Kiosk screen saved",
    "settings.autonomousCredentials": "Bulins logins for the kiosk",
    "settings.autonomousCredentialsHint":
      "The kiosk signs in to the Bulins site by itself with the chosen saved login - the first visit of the day included - and never asks for a manual login while one is saved. Save as many logins (username + password) as needed; they never expire and stay on this computer until deleted here. Deleting the last one makes the kiosk's screen ask for a login again.",
    "settings.autonomousLogin": "Login the kiosk signs in with",
    "autonomous.credentialsSaved": "Signing in as: {user}",
    "autonomous.credentialsNone": "No saved login - the kiosk asks for it on its screen.",
    "autonomous.credentialsDelete": "Delete this login",
    "autonomous.credentialsDeleted": "The kiosk's Bulins login was deleted",
    "autonomous.credentialsUser": "Bulins username",
    "autonomous.credentialsPass": "Bulins password",
    "autonomous.credentialsAdd": "Save new login",
    "autonomous.credentialsAdded": "Saved login: {user}",
    "autonomous.credentialsAddMissing": "Enter both the username and the password",
    "autonomous.credentialsAddFailed": "The login could not be saved",
    "autonomous.credentialsSwitched": "The kiosk now signs in as {user}",
    // The Settings tab's admin-only Skip printing switch: the app skips the
    // printing steps it normally does by itself (the certificate print before
    // Bulins opens, the kiosk's scan print, the downloaded PDFs).
    "settings.skipPrinting": "Skip printing",
    "settings.skipPrintingHint":
      "On: the app skips its printing steps on this computer - the certificate is not printed before Bulins opens, the kiosk does not print the scan and the downloaded policy PDFs are not printed. The Print buttons still print when you press them. Admins only.",
    "skipPrinting.toggle": "Turn on Skip printing",
    "skipPrinting.toggleHint":
      "Skips every printing step the app does by itself: the certificate print before Bulins opens, the kiosk's scan print and the automatic printing of the downloaded policy and invoice PDFs.",
    "skipPrinting.on": "Skip printing: on",
    "skipPrinting.off": "Skip printing: off",
    "skipPrinting.savedOn": "Printing is skipped on this computer",
    "skipPrinting.savedOff": "Printing is required again",
    // The Settings tab's default printer and scanner (admins only): the printer
    // every silent print goes to and the scanner the kiosk's "Start scanning"
    // button acquires the document on. Automatic leaves each to Windows.
    "settings.devices": "Printer & scanner",
    "settings.devicesHint":
      "The devices used on this computer. Changing one takes effect with the next print or scan - no restart needed. Admins only.",
    "settings.defaultPrinter": "Printer",
    "settings.defaultPrinterHint":
      "Where every print the app makes goes (the certificate, the kiosk's scan and the downloaded PDFs). Automatic uses the Windows default printer.",
    "printer.auto": "Automatic (Windows default)",
    "printer.saved": "Printer saved",
    "settings.defaultScanner": "Scanner",
    "settings.defaultScannerHint":
      "The scanner the kiosk's Start scanning button takes the document from. Automatic uses the first flatbed scanner.",
    "scanner.auto": "Automatic (first scanner)",
    "scanner.saved": "Scanner saved",
    "scanner.none": "No scanner found on this computer",
    // The Settings tab's blanc stack: the pre-numbered blank policy forms loaded
    // in the kiosk's printer. The kiosk's own visit takes the next blanc from it
    // by itself (docs/blanc-stack.md). Admins only.
    "settings.blancStack": "Blancs in the kiosk printer",
    "settings.blancStackHint":
      "The pre-numbered blank policy forms loaded in the kiosk's printer, lowest number first (the top sheet). A policy the kiosk issues takes the next blanc as its blanc number by itself, and every finished kiosk policy moves the number one forward. A worker's own walk-in never uses the stack. Admins only.",
    "settings.blancStart": "Starting number",
    "settings.blancEnd": "Ending number",
    "blancStack.none": "No blancs loaded",
    "blancStack.next": "Next blanc: {n} - {left} of {total} left",
    "blancStack.finished": "The loaded blancs are used up (last: {e})",
    "blancStack.saved": "The blancs in the printer are saved",
    "blancStack.cleared": "The blancs in the printer are cleared",
    "blancStack.invalid":
      "Enter the starting and the ending number (the ending one not lower than the starting one)",
    "blancStack.unavailable": "The blancs can only be set in the app window",
    "add.emailInfo": "Email",
    "add.emailInfoHint":
      "Show the email title and description in its own window, so it stays readable while the Bulins form covers this page.",
    "bulinsField.engineNumber": "Engine number",
    "bulinsField.modelYear": "Model year",
    "bulinsField.registrationDate": "First registration",
    "bulinsField.registrationNumber": "Registration certificate no.",
    "bulinsField.vehicleClass": "Vehicle class",
    "bulinsField.fuel": "Fuel",
    "bulinsField.purpose": "Purpose",
    "bulinsField.engineCapacity": "Engine capacity",
    "bulinsField.power": "Engine power (kW)",
    "scans.opened": "Scan read — the walk-in form is open.",
    "scans.cancel": "Cancel",
    "scans.fill": "Fill",
    "scans.clear": "Clear",
    "scans.cancelPrompt": "Cancel this walk-in? The original scan will stay in Scans and will not reopen automatically.",
    "scans.continue": "Continue working",
    "scans.recover": "Finish issued policy",
    "scans.issuedPrompt": "Bulins has already issued this policy. Return to the dashboard and finish recording it later? This does not annul the policy.",
    "scans.failed": "Could not safely close this scan. Please try again.",
    "scans.mismatch": "The issued policy and the downloaded documents disagree. Check the numbers before saving.",
    "scans.show": "Show certificate",
    "scans.source": "Scanned",
    "scans.translated": "Translated",
    "scans.default": "Office default",
    "scans.employee": "Employee entry",
    "scans.check": "Check this value",
    "scans.conflict": "Conflicting translations. Select manually",
    "scans.queued": "A scan is waiting; finish what you are doing first.",
    "scans.openConfirm": "Open the walk-in form for the scanned document?",
    "scans.unreadable": "The scan could not be read.",
    "scans.unreadableOpened":
      "The scan could not be read — the walk-in form is open; fill it in by hand.",
    "scans.warningTitle": "Scan warning",
    "scans.warningDecode":
      "The scan image could not be decoded. OCR read the original image without detection, straightening, splitting or enhancement — check every field.",
    "scans.warningPreprocess":
      "The scan could not be prepared for reading. OCR read it without all of the enhancements — check every field.",
    "scans.warningMultiPage":
      "This multi-page picture could not be straightened automatically. OCR read the pages as they are — check every field.",
    "scans.warningPlate":
      "The certificate QR code shows plate {qr}, but OCR read {ocr}. Check the plate.",
    "add.emailLost":
      "This email is no longer reserved for you: it was taken by another worker or handled while you were disconnected.",
    "add.conversationHistory": "Conversation",
    "add.conversationEmpty": "No replies yet.",
    "add.conversationLoading": "Loading conversation…",
    "add.conversationUnavailable":
      "The older conversation could not be loaded; the quoted emails and your replies are shown below.",
    "add.messageFromBroker": "Client",
    "add.messageFromEmployee": "Employee",

    "email.noSubject": "(no subject)",
    "email.from": "From:",
    "email.date": "Date:",
    "email.emptyBody": "(empty body)",
    "email.reply": "Reply",
    "email.forward": "Forwarded",
    "email.threadCount": "{n} emails",
    "email.replyCount": "{n} replies",
    "email.replyCountOne": "1 reply",
    "email.arrived": "Arrived {t}",
    "email.waitingNow": "just now",
    "email.waitingMin": "{n} min ago",
    "email.waitingHours": "{h} h {m} min ago",
    "email.overdue": "Waiting over 10 minutes",
    "email.latestMessage": "Latest message",
    "email.earlierMessage": "Earlier email #{n}",
    "email.attachments": "Attachments",
    "email.noAttachments": "No attachments.",
    "email.attachment": "attachment",
    "email.downloading": "Downloading… {percent}%",
    "email.downloadingUnknown": "Downloading…",
    "email.downloadRetrying": "Connection lost — retrying…",
    "email.downloadFailed": "Download failed — retrying…",
    "email.downloadTooLarge": "File too large to download",
    "email.downloadCompressed": "Compressed copy",
    "email.downloaded": "Downloaded",
    "email.zoomIn": "Zoom in",
    "email.zoomOut": "Zoom out",
    "email.resetZoom": "Reset zoom",
    "email.rotateLeft": "Rotate left",
    "email.rotateRight": "Rotate right",
    "email.print": "Print picture",
    "email.printSuccess": "Picture sent to printer",
    "email.printCancelled": "Printing cancelled",
    "email.printFailed": "Printing failed",
    "email.close": "Close",
    "email.markIrrelevant": "Discard this card",
    "email.irrelevantConfirm":
      "Discard this card? Nothing is deleted: the email stays in the office's mailbox, and the card stays in today's search for 24 hours.",
    "email.irrelevantMarked": "Card hidden — still in today's search",
    "email.opening": "Opening…",
    "email.brokerCodeTitle": "Broker code",
    "email.answered": "Answered",
    "email.answeredSection": "Answered — awaiting broker reply",
    "email.lowPrioritySection":
      "Low priority — answered, awaiting broker reply",
    "email.lowPriorityAwaiting": "low priority · awaiting broker",
    "email.lowPriorityHidden":
      "{n} low-priority conversation(s) hidden until the client answers.",
    "email.answeredAt": "Answered {t}",
    "email.awaitingBroker": "awaiting broker",
    "email.allAnswered": "All caught up — waiting for the brokers.",
    "email.searchPlaceholder": "Search emails…",
    "email.searchClear": "Clear search",
    "email.searchNoResults": "No emails match “{q}”.",
    "email.archiveSection": "Today's emails (archive) · {n}",
    "email.archiveHint":
      "Emails already handled today. Click one to read the whole email; the server keeps them for the rest of the day so this search can still find them.",
    "email.archivedAt": "Handled {t}",
    "email.archiveCompleted": "Completed",
    "email.archiveDismissed": "Dismissed",
    "email.archiveRead": "Read",


    pricing: "Pricing",
    viewPricing: "View/Edit Pricing",
    editPricing: "Edit Pricing",
    vehicleType: "Vehicle Type",
    duration: "Duration",
    days: "days",
    pricingUpdated: "Pricing updated",

    "duration.15": "15 days",
    "duration.30": "1 month",
    "duration.90": "3 months",
    "vehicle.Automobile": "Car",
    "vehicle.Motor": "Motorcycle",
    "vehicle.Bus": "Van",
    "vehicle.Trailer": "Trailer",
    "edit.priceUnavailable":
      "No tariff for this vehicle type and duration - the price was not changed.",
    "edit.pricingLoadFailed":
      "Failed to load the tariffs - the price was not recalculated.",

    "outbox.queuedToast":
      "No connection to the server. The policy is saved on this computer and will be sent automatically - you can continue with the next one.",
    "outbox.deliveredToast": "Queued policy delivered: {label}",
    "outbox.deliveredReplyFailed":
      "Queued policy {label} was saved, but the return email failed: {e}",
    "outbox.failedToast": "The server rejected queued policy {label}: {e}",
    "outbox.authToast":
      "Your session expired - log in again to send the queued policies.",
    "outbox.badgeQueued": "{n} queued",
    "outbox.badgeFailed": "{n} failed",
    "outbox.badgeTitle": "Requests waiting to be sent to the server",
    "outbox.panelTitle": "Queued requests",
    "outbox.panelHint":
      "Saved on this computer. Retrying every {s} s until the server answers - also after restarting the app.",
    "outbox.retryNow": "Retry now",
    "outbox.retry": "Retry",
    "outbox.discard": "Discard",
    "outbox.discardConfirm":
      "Discard this policy? It has NOT reached the server and its data and files will be lost.",
    "outbox.offline": "Offline - no connection to the server",
    "outbox.online": "Connected",
    // Reply emails the server keeps retrying: the insurance IS saved, only the
    // return email with its files has not reached the broker.
    "replyEmails.badge": "{n} unsent files",
    "replyEmails.banner":
      "{n} saved insurance(s) whose files were not sent to the broker.",
    "replyEmails.bannerOpen": "Show",
    "replyEmails.bannerHint":
      "The insurance is saved. Only the email with its files has not reached the broker - click for details or to stop the retries.",
    "replyEmails.bannerStoppedHint":
      "The retries were stopped: the files have to be sent by hand.",
    "replyEmails.pendingTitle": "Reply emails waiting to be sent",
    "replyEmails.sending": "Retrying",
    "replyEmails.stopped": "Stopped",
    "replyEmails.soon": "Next attempt shortly",
    "replyEmails.nextAttempt": "Next attempt in {m} min",
    "replyEmails.attempts": "{n} attempt(s)",
    "replyEmails.explain":
      "The insurance is saved. The email with its files has not reached the broker yet - it is retried automatically for a few hours, then stopped (you can retry it here or send the files by hand).",
    "replyEmails.reason": "Retries stopped: {e}",
    "replyEmails.stoppedToast":
      "The reply email for insurance {b} cannot be sent ({e}). The insurance is saved - the files have to be sent by hand.",
    "replyEmails.retry": "Retry",
    "replyEmails.cancel": "Stop retrying",
    "replyEmails.cancelHint": "Stop retrying this email",
    "replyEmails.cancelConfirm":
      "Stop retrying this reply email?\n\nInsurance {b} is already saved on the server, but its files were never sent to {email}. You will have to send them by hand - the app will not try again.",
    "replyEmails.cancelled": "Retries stopped - the files have to be sent by hand",
    "replyEmails.pill": "Files not sent",
    "replyEmails.pillHint":
      "The insurance is saved. The email with its files has not reached the broker; it is retried automatically for a few hours.",
    "replyEmails.pillStoppedHint":
      "The insurance is saved, but the email with its files could not be sent and the retries were stopped. The files have to be sent by hand.",
    "outbox.nextRetry": "Next attempt in {s} s",
    "outbox.sendingNow": "Sending…",
    "outbox.status.pending": "Waiting",
    "outbox.status.sending": "Sending",
    "outbox.status.auth": "Log in again",
    "outbox.status.failed": "Rejected",
    "outbox.status.sent": "Delivered",
    "outbox.attempts": "attempts: {n}",
    "outbox.empty": "Nothing queued.",
    "outbox.emailQueued":
      "This email's policy is queued and will be sent automatically.",
    // Auto-update banner (renderUpdateBanner below).
    "update.downloading": "Downloading update {version}… {percent}%",
    "update.downloadingUnknown": "Downloading update {version}…",
    "update.unknownVersion": "a new version",
    "update.ready": "Update {version} is ready to install",
    "update.readyHint":
      "Restart to apply it now, or it will be installed when the app is closed.",
    "update.restartNow": "Restart now",
    "update.later": "Later",
    "update.restarting": "Restarting…",
    "update.restartFailed":
      "Could not restart — close and open the app manually to apply the update.",
    // Server error messages (mapped to translation keys in translateError below).
    "err.invalidCredentials": "Invalid username or password",
    "err.tooManyLoginAttempts":
      "Too many failed login attempts. Try again later.",
    "err.usernamePasswordRequired": "Username and password are required",
    "err.usernameLength": "Username must be at least 2 characters",
    "err.passwordLength": "Password must be at least 6 characters",
    "err.accountSuspended": "Account suspended",
    "err.accountDeleted": "Account deleted",
    "err.branchDisabled": "This branch is disabled",
    "err.branchExists": "A branch with this name already exists",
    "err.branchNameRequired": "Branch name is required",
    "err.branchNameLength": "Branch name must be 100 characters or fewer",
    "err.branchNotFound": "Branch not found",
    "err.accessDeniedRole": "Access denied: unknown role",
    "err.usernameExists": "Username already exists",
    "err.blancExists": "An insurance with this blank number already exists",
    "err.blancOutsideBrokerBatches":
      "This blank number is not in any of the broker's blank batches",
    "err.blancBelongsToAnotherBroker":
      "This blank number is in another broker's blank batches ({broker}). Change the blank number to save the insurance.",
    "err.blancBelongsToOffice":
      "This blank number belongs to our office's blank batches ({broker}). Confirm to use it.",
    "err.insuranceNotFound": "Insurance not found",
    "err.cannotModifyDeleted": "A deleted insurance cannot be modified",
    "err.cannotAnnulDeleted": "A deleted insurance cannot be annulled",
    "err.alreadyAnnulled": "Insurance already annulled",
    "err.notAnnulled": "Insurance is not annulled",
    "err.alreadyAwaitingDecision":
      "This insurance is already waiting for an annulment decision",
    "err.notAwaitingDecision":
      "This insurance is not waiting for an annulment decision",
    "err.decideAnnulmentFailed": "The annulment decision could not be saved",
    "err.cancelAnnulmentFailed": "The annulment request could not be refused",
    "err.ownSalaryFailed": "Your salary could not be loaded",
    "err.onlyAdminAnnulFault":
      "Only admins can change the fault of an annulled insurance",
    "err.onlyAdminRestoreAnnul":
      "Only admins can restore an annulled insurance",
    "err.onlyAdminAuthor": "Only admins can change the author of an insurance",
    "err.onlyAdminBroker": "Only admins can change the broker of an insurance",
    "err.brokerChangeAnnulled":
      "The broker of an annulled insurance cannot be changed",
    "err.authorRequired": "The author is required",
    "err.authorNotFound": "Author not found",
    "err.emailBrokerOnly": "Email policies are paid from the broker balance only",
    "err.onlyEmailBroker": "Only email policies can be paid from a broker balance",
    "err.nonTurkWalkInOnly": "The non-Turk tax only applies to walk-in policies",
    "err.adminOnlyKindCreate": "Only admins can create this kind of insurance",
    "err.adminOnlyKindEdit": "Only admins can edit this kind of insurance",
    "err.adminOnlyKindAnnul": "Only admins can annul this kind of insurance",
    "err.hollowAnnul":
      "A hollow insurance cannot be annulled - delete it instead (that gives the blanc back)",
    "err.senderNotBroker": "The email sender is not linked to a broker",
    "err.brokerNegativeBalance":
      "Broker request rejected: the broker balance would go negative",
    "err.brokerCutOff":
      "Broker is cut off; new insurances cannot be created until the broker is re-enabled",
    "err.payerInvalid": "The fee payer must be 'broker', 'worker' or 'none'",
    "err.dateFormat": "Date must be in YYYY-MM-DD format",
    "err.creationDateFormat": "Creation date must be in YYYY-MM-DD HH:MM:SS format",
    "err.insufficientCash": "Insufficient cash for the reduction",
    "err.invalidDuration": "Invalid duration",
    "err.invalidVehicleType": "Invalid vehicle type",
    "err.userNotFound": "User not found",
    "err.userNotDeleted": "The user is not deleted",
    "err.brokerNotFound": "Broker not found",
    "err.brokerNotDeleted": "The broker is not deleted",
    "err.brokerApiCidr":
      "The address must be an IP address or CIDR range (e.g. 203.0.113.10/32)",
    "err.brokerApiExpires": "The expiry date is not valid",
    "err.brokerApiKeyNotFound": "API key not found for this broker",
    "err.brokerApiKeyRevoked":
      "A revoked API key cannot be edited — delete it or issue a new one",
    "err.brokerApiScopesRequired": "At least one permission (scope) is required",
    "err.brokerApiIpNotFound": "Registered IP not found",
    "err.brokerDeleted": "This broker is deleted and has to be restored first",
    "err.clientNotFound": "Client not found",
    "err.transactionNotFound": "Transaction not found",
    "err.transactionAlreadyDeleted": "The transaction is already deleted",
    "err.blancBatchNotFound": "Blanc batch not found",
    "err.cannotDeleteSelf": "You cannot delete your own account",
    "err.cannotDeleteAdmin": "An admin account cannot be deleted",
    "err.cannotSuspendAdmin": "An admin account cannot be suspended",
    "err.cannotChangeAdminRole": "The role of an admin cannot be changed",
    "err.ownTransactionsOnly": "You can only edit your own transactions",
    "err.accountNotBroker": "This account is not linked to a broker",
    "err.ownBrokerOnly": "You can only view your own broker",
    "err.statusInvalid": "Status must be 'active' or 'suspended'",
    "err.roleInvalid": "Role must be 1, 2 or 3",
    "err.nameEmpty": "Name cannot be empty",
    "err.nameRequired": "Name is required",
    "err.usernameRequired": "Username is required",
    "err.bodyTextRequired": "Reply text is required",
    "err.amountPositive": "Amount must be a positive number",
    "err.balanceNonNegative": "Balance must be a non-negative number",
    "err.priceNonNegative": "Price must be a non-negative number",
    "err.durationPositive": "Duration must be a positive number",
    "err.brokerIdInvalid": "Broker must be a valid identifier",
    "err.brokerNameExists": "A broker with this name already exists",
    "err.tariffFieldsRequired": "Vehicle type, duration and price are required",
    "err.pricingFormat": "Invalid pricing data format",
    "err.tariffsRequired": "At least one tariff is required",
    "err.typeInvalid": "Type must be 'increase' or 'reduce'",
    "err.cashTypeInvalid": "Type must be 'increase', 'reduce' or 'handover'",
    "err.usernameBalanceRequired": "Username and balance are required",
    "err.noBatch": "No batch given",
    "err.rangeRequired": "Range start and end are required",
    "err.rangeOrder": "Range end must be greater than or equal to range start",
    "err.rangeTooLarge": "Range start / end is too large",
    "err.rangeWhole": "Range start and end must be non-negative whole numbers",
    "err.nothingToUpdate": "Nothing to update",
    "err.partInvalid": "Part must be 'CardPart' or 'BrokerPart'",
    "err.reasonRequired": "Reason is required",
    "err.recipientRequired": "Enter who received the money",
    "err.handoverReturnTooMuch":
      "The amount is more than what is still handed over",
    "err.handoverAlreadyReturned":
      "This hand-over has already been fully returned",
    "err.handoverHasReturns":
      "A hand-over that has been (partly) returned cannot be deleted; undo the remaining amount instead",
    "err.handoverReturnLocked":
      "A hand-over return cannot be edited or deleted",
    "err.notHandover": "This entry is not a cash hand-over",
    "err.handoverDeleted": "A deleted hand-over cannot be returned",
    "err.amountBelowReturned": "The amount is below what was already returned",
    "err.destinationInvalid": "Destination must be 'drawer' or 'bank'",
    "err.handoverTypeFixed":
      "A hand-over cannot be changed into an increase or an expense (or the other way round); delete the entry and record the right one instead",
    "err.insufficientBrokerCash":
      "That is more money than the branch's Cash from brokers holds",
    "err.handoverPoolFixed":
      "A hand-over cannot change the pool it was taken from; delete the entry and record the right one instead",
    "err.sourceInvalid": "Source must be 'Card' or 'Broker'",
    "err.movementNotFound": "Balance movement not found",
    "err.movementIdInvalid": "Invalid movement id",
    "err.amountNonZero": "Amount must be a non-zero number",
    "err.typeEmpty": "Type cannot be empty",
    "err.movementAlreadyDeleted": "Movement is already deleted",
    "err.movementNotDeleted": "Movement is not deleted",
    "err.failedLoadInsurances": "Failed to load insurances",
    "err.failedUpdateInsurance": "Failed to update insurance",
    "err.insuranceNoSaleRow":
      "This insurance has no sale row in the broker history; repair its history before changing its price",
    "err.annulFeeNoFault":
      "A no-fault annulment cannot have a fee; choose the broker or the worker as the payer to charge one",
    "err.failedAnnullInsurance": "Failed to annul insurance",
    "err.failedCreateInsurance": "Failed to create insurance",
    errorPrefix: "Error",

  },
  bg: {
    brand: "Застрахователна конзола",
    // Заявки от брокери, изпратени през BrokerClient: картите на таблото и
    // формата, отворена от такава заявка.
    "requests.title": "Заявки от брокери",
    "requests.cardChip": "Заявка от брокер",
    "requests.cardTitle": "Заявка",
    "requests.searchPlaceholder": "Търсене в заявките…",
    "requests.empty": "Няма заявки от брокери.",
    "requests.status.pending": "Чака одобрение",
    "requests.status.approved": "Одобрена",
    "requests.status.rejected": "Отказана",
    "requests.status.cancelled": "Оттеглена",
    // Card pre-payment the broker took from the BrokerClient for this request.
    "requests.payment.title": "Плащане с карта",
    "requests.payment.paid": "Платено с карта",
    "requests.payment.open": "Чака се плащане с карта",
    "requests.payment.failed": "Плащането с карта не успя",
    "requests.payment.expired": "Плащането с карта изтече",
    "requests.payment.cancelled": "Плащането с карта е отменено",
    "requests.payment.paidAmount": "Платено с карта: {amount}",
    "requests.payment.paidHint":
      "Клиентът на брокера е платил с карта. Сумата вече е по сметката на брокера; записването на полицата все още удържа обичайната брокерска цена.",
    "requests.payment.openHint":
      "Брокерът е започнал плащане с карта за тази заявка. То още не е потвърдено.",
    "requests.fields.title": "Данни за полицата",
    "requests.infoTitle": "Клиент и автомобил",
    "requests.fields.country": "Държава",
    "requests.fields.clientName": "Име на клиент",
    "requests.fields.address": "Адрес",
    "requests.fields.chassisNumber": "VIN (номер на рама)",
    "requests.fields.carBrand": "Марка автомобил",
    "requests.fields.carModel": "Модел",
    "requests.fields.color": "Цвят",
    "requests.fields.carNumber": "Номер автомобил",
    "requests.fields.policyNumber": "Полица номер",
    "requests.fields.blancNumber": "Бланка номер",
    "requests.fields.duration": "Срок",
    "requests.fields.vehicleType": "Вид превозно средство",
    "requests.fields.startDate": "Начална дата",
    "requests.fields.currency": "Валута",
    // Данните за автомобила, които Bulins иска, с думите на портала.
    "requests.fields.engineNumber": "Номер на двигател",
    "requests.fields.carBrandOther": "Друга марка (извън списъка)",
    "requests.fields.carModelOther": "Друг модел (извън списъка)",
    "requests.fields.vehicleTypeVolume": "Вид МПС по обем/тонаж/места",
    "requests.fields.engineCapacity": "Обем на двигателя",
    "requests.fields.coupe": "Купе",
    "requests.fields.vehicleKind": "Вид МПС",
    "requests.fields.seats": "Брой места",
    "requests.fields.doors": "Брой врати",
    "requests.fields.alarm": "Аларма",
    "requests.fields.mode": "Режим на заявката",
    "requests.mode.express": "Експресна заявка",
    "requests.mode.standard": "Обикновена заявка",
    "requests.mode.expressShort": "Експресна",
    "requests.mode.standardShort": "Обикновена",
    "requests.mode.expressHint": "по-бърза обработка",
    "requests.mode.standardHint": "по-бавна обработка",
    "requests.notProvided": "не е подадено",
    "requests.unreadBrokerMessage": "Ново съобщение от брокер",
    "requests.brokerMessage": "От брокера",
    "requests.brokerEditing": "Брокерът редактира",
    "requests.claimed": "Взета за работа",
    "requests.lowPrioritySection": "Нископриоритетни — в процес на работа",
    "requests.brokerEditingHint":
      "Брокерът редактира тази заявка. Ще се върне, когато я запази.",
    "requests.alreadyClaimed":
      "Друг служител вече работи по тази заявка.",
    "requests.deletedWhileWorking":
      "Брокерът изтри тази заявка, така че полицата не може да бъде запазена. Въведеното не е изпратено.",
        "requests.refundWhileWorking":
      "Брокерът поиска връщане на плащането с карта за тази заявка. Спрете обработката; заявката е освободена, за да може офисът да реши връщането.",
"requests.withdrawn": "Брокерът оттегли тази заявка.",
    "requests.documents": "Документи",
    "requests.conversation": "Разговор",
    "requests.print": "Печат",
    "requests.broker": "Брокер",
    "requests.office": "Офис",
    "requests.open": "Отвори формата",
    "requests.reject": "Откажи",
    "requests.rejectConfirm": "Да се откаже ли заявката?",
    "requests.rejectPrompt": "Причина за отказа",
    "requests.rejected": "Заявката е отказана.",
    "requests.saveAccepts": "Записването на полицата приема заявката.",
    "requests.replyPlaceholder": "Отговор до брокера…",
    "requests.loadFailed": "Заявките от брокери не могат да бъдат заредени.",
    "requests.archiveSection": "Обработени заявки · {n}",
    "requests.archiveHint":
      "Заявки, приети или отказани днес. Пазят се до края на деня, за да могат да се намерят с това търсене.",
    "add.notProvidedByBroker": "не е подадено от брокера",
    username: "Потребителско име",
    password: "Парола",
    branch: "Клон",
    login: "Вход",
    showPassword: "Покажи паролата",
    hidePassword: "Скрий паролата",
    enterCredentials: "Въведете потребителско име и парола",
    accessDenied: "Отказан достъп",
    sessionExpired: "Сесията изтече",
    serverError: "Сървърна грешка",
    blockedBeforeServer:
      "Заявката е блокирана преди да достигне сървъра (защитна стена на хостинга, антивирус или мрежов прокси)",
    "net.connected": "Свързан",
    "net.offline": "Няма връзка",
    "net.checking": "Проверка…",
    "net.slow": "Бавна връзка",
    "login.retrying": "Сървърът е недостъпен — нов опит…",
    "login.retryingSlow": "Сървърът отговаря бавно — нов опит…",
    "login.signingIn": "Влизане…",
    "login.waitingServer": "Изчакване на сървъра…",
    "login.offline": "Няма връзка — сървърът е недостъпен",
    "login.success": "Успешен вход — зареждане…",
    "login.elapsed": "{seconds} с",
    "login.timeout":
      "Сървърът не отговори навреме — възможно е входът вече да е приет. Опитайте отново.",
    "login.networkFailed":
      "Няма отговор от сървъра — проверете връзката и опитайте отново.",
    "login.noToken":
      "Отговорът на сървъра е непълен — опитайте отново.",
    "login.branchListUnverified":
      "Списъкът с клонове не можа да се зареди от сървъра, затова избраният клон може да е остарял.",
    branchChanged:
      "Клонът „{from}“ вече не е наличен; използва се „{to}“.",
    "login.replaced":
      "Входът беше заменен от по-нов. Моля, влезте отново.",
    logout: "Изход",

    "nav.dashboard": "Табло",
    "nav.users": "Потребители",
    "nav.passwordRequests": "Заявки за парола",
    "nav.branches": "Клонове",
    "nav.insurances": "Застраховки",
    "nav.insurancesByDate": "Застраховки по дата",
    "nav.currentCash": "Наличен кеш",
    "nav.reconcile": "Дневен отчет",
    "nav.diagnostics": "Диагностика",
    "nav.settings": "Настройки",
    settingsSaved: "Настройката е запазена",

    // Админ и служител > Сметки. Всички брокери; брокер с неплатена сметка се
    // плаща тук, а на брокер без сметка може да се добави баланс предварително
    // (кредит). Служителите виждат само сумата, админът също и разбивката.
    "nav.bills": "Сметки",
    "bills.hint":
      "Всички брокери; изберете сметка и запишете плащането или добавете баланс, който брокерът оставя предварително.",
    "bills.subtitleAdmin":
      "Всички брокери. Неплатените сметки са с кратка разбивка и всяка се плаща отделно: в брой в клон, като предаване или с кредит от предаване. На брокер без сметка може да се добави баланс предварително като кредит.",
    "bills.subtitleEmployee":
      "Всички брокери. Изберете сметка и запишете плащането или добавете баланс, който брокерът оставя предварително.",
    "bills.billingOff":
      "Билингът е изключен на сървъра; плащането на сметка не е налично в момента.",
    "bills.statBrokers": "Брокери с неплатени сметки",
    "bills.statTotal": "Общо за плащане",
    "bills.empty": "Още няма брокери.",
    // Сметки: превключвател Неплатени / Платени (админ). Платените сметки
    // остават достъпни и след като брокерът изчезне от неплатените.
    "bills.modeOpen": "Неплатени",
    "bills.modePaid": "Платени",
    "bills.paidSubtitle":
      "Вече платени сметки, най-новият период първи. Натиснете името на брокер, за да отворите историята на салдото му.",
    "bills.paidEmpty": "Още няма платена сметка.",
    "bills.paidAt": "Платена на",
    "bills.paidBy": "Платена от",
    "bills.colTotal": "За плащане",
    "bills.colPeriod": "Период",
    "bills.colCarried": "Предходен период",
    "bills.colPeriodOwed": "Дължимо за периода",
    "bills.colPeriodTotal": "Общо",
    "bills.colPaidInPeriod": "Плащания през периода",
    "bills.colPayable": "Остава за плащане",
    "bills.colStatus": "Статус",
    "bills.billSelect": "Сметка за плащане",
    "bills.pay": "Плати",
    "bills.payTitle": "Плащане на сметка",
    "bills.payInfo": "{broker} · {period} · за плащане: {amount}",
    // A broker payment (a top-up or a hand-over) can be connected to a bill.
    "bills.colBill": "Сметка",
    "bills.connectPayment": "Свържи със сметка",
    "bills.connectPaymentHint":
      "Свържи това плащане с една от сметките на брокера или го откачи. Парите се броят към периода на тази сметка.",
    "bills.connectPaymentInfo": "Плащане {amount} · {date}",
    "bills.connectPaymentNone": "Без сметка",
    "bills.connectPaymentSaved": "Плащането е свързано със сметката",
    "bills.connectPaymentCleared": "Плащането е откачено от сметката",
    "bills.method": "Начин на плащане",
    "bills.methodCash": "В брой в клон",
    "bills.methodHandover": "Предаване на собственика",
    "bills.methodCredit": "С кредит от предаване",
    "bills.recipient": "Получил парите",
    "bills.recipientPlaceholder": "Име на човека, който получи парите",
    "bills.amountReceived": "Получена сума",
    "bills.amountHint":
      "Поне {amount}. Всичко над сметката остава по баланса на брокера като кредит за следващата сметка.",
    "bills.amountTooLow": "Сумата трябва да е поне {amount}.",
    "bills.paid": "Сметката е платена",
    "bills.paidCredit": "Сметката е платена с кредит от предаване",
    "bills.paidWithCredit": "Сметката е платена — {amount} остава като кредит",
    "bills.creditUsed": "Кредитът от предаване е приложен",
    "bills.addBalance": "Добави баланс",
    "bills.addBalanceInfo":
      "Пари предварително за {broker} (няма неплатена сметка).",
    "bills.addBalanceHint":
      "Парите остават по баланса на брокера като кредит и следващата сметка ги приспада.",
    "bills.upfrontReason": "Предплащане (кредит)",
    "bills.balanceAdded": "Балансът е добавен",
    "bills.skipCutoff": "Пропусни блокиране",
    "bills.skipCutoffHint":
      "Брокерът да не бъде блокиран за тази сметка; тя остава отворена и може да се плати по-късно. Важи само за тази сметка.",
    "bills.turnOnCutoff": "Включи блокиране",
    "bills.turnOnCutoffHint":
      "Върни автоматичното блокиране за тази сметка. Просрочена сметка отново ще блокира брокера.",
    "bills.cutOffSkippedSaved": "Блокирането е пропуснато за тази сметка",
    "bills.cutOffRestoredSaved": "Блокирането е включено отново за тази сметка",
    "bills.cutOffSkippedTag": "блокирането е пропуснато",
    "bills.cutOffSkippedHint":
      "Блокирането е пропуснато за тази сметка — брокерът не е блокиран заради нея. Важи само за тази сметка.",
    "err.billSkipOnlyOpen": "Само неплатена сметка може да пропусне блокирането",
    "bills.dueWithCut": "до {due} 23:59 ч. · блокиране от {cut} 00:00 ч.",
    "bills.dueBy": "до {due} 23:59 ч.",
    "bills.cutFrom": "блокиране от {cut} 00:00 ч.",
    // Избраната сметка като разчет (същите числа като таблицата със сметки
    // в сайта). Статусите са със същите думи като в сайта.
    "bills.carriedOwedHint":
      "Остава дължимо от предходния период — добавено към тази сметка.",
    "bills.carriedCreditHint":
      "Кредит от предходния период — приспаднат от тази сметка.",
    "bills.periodOwedHint":
      "Полиците от този период, преди да се добави салдото от предходния период.",
    "bills.periodTotalHint":
      "Начисленото за периода плюс салдото от предходния период. Положително = кредит, който преминава към следващата сметка; отрицателно = още дължимо.",
    "bills.paidInPeriodHint":
      "Плащания, направени през периода, включително приложен кредит от предаване.",
    "bills.payableHint": "Остава за плащане по тази сметка.",
    "bills.exceedsPolicies":
      "Тази сметка иска с {amount} повече от полиците в нея — офисът трябва да я коригира.",
    "bills.statusOpen": "За плащане",
    "bills.statusPaid": "Платена",
    "bills.statusCarried": "Включена в следваща сметка",
    "bills.statusAdjusted": "Коригирана",
    "bills.statusCredit": "Покрита с кредит",
    "bills.statusPaidInPeriod": "Покрита с плащания",
    "bills.statusPartial": "Частично покрита",
    "bills.statusAnomaly": "Проверете с офиса",
    "bills.breakdownTitle": "Кратка разбивка",
    "bills.breakdownDuration": "{count} × {duration} дни{annulled}",
    "bills.breakdownDurationAnnulled": " ({n} анулирани)",
    "bills.breakdownAnnulled": "Анулирани полици: {count}",
    "bills.breakdownCarriedOver": "Неплатено от предходен период: {amount} EUR",
    "bills.breakdownCreditPrev": "Кредит от предходен период: -{amount} EUR",
    "bills.breakdownCreditNext": "Кредит към следващия период: {amount} EUR",
    "bills.breakdownCreditApplied": "Приложен кредит от предаване: {amount} EUR",
    "bills.breakdownRevival": "Възстановена полица #{policy}: {amount} EUR",
    "bills.breakdownAdjusted":
      "Коригирана: беше {was} EUR, сега {now} EUR ({reason})",
    "bills.breakdownSub":
      "Суб-брокер: за плащане {charged} EUR · към нас {cost} EUR · печалба {profit} EUR",
    "err.billNotOpen": "Тази сметка вече не е отворена за плащане",
    "err.billAmountTooLow": "Сумата е под оставащото за плащане",
    "err.billsNoCredit": "Няма наличен кредит от предаване",
    "err.billsNoUnpaid": "Няма неплатена сметка за този брокер",
    "err.branchRequired": "За плащане в брой е нужен клон",

    // Админ > Печалби. Цените на Булинс и малките печалби за полица остават на
    // компютъра на админа: пазят се в localStorage и само отчетът се изчислява
    // от полиците, които сървърът и без това връща.
    "nav.profits": "Печалби",
    "profits.localOnly":
      "Изчислява се само на този компютър - цените по-долу никога не се качват на сървъра.",
    "profits.settings": "Цена на Булинс и малка печалба",
    "profits.settingsHint":
      "За всяка полица: чиста печалба = базова цена на застраховката - цена на Булинс + малката печалба, въведена по-долу, а плащането към Булинс е цената на Булинс минус същата малка печалба. За полиците на място се използва цената на място, а за брокерските - брокерската цена. Броят се само полиците с въведена цена на Булинс. Нова дата преизчислява отчета веднага; натиснете Изчисли, за да приложите цените по-долу и да ги запазите на този компютър.",
    "profits.bulinsTable": "Цена на Булинс (за полица)",
    "profits.profitTable": "Малка печалба (за полица)",
    "profits.type": "Вид превозно средство",
    "profits.otherType": "Други",
    "profits.otherDuration": "Друга",
    "profits.emptyHint":
      "Празна клетка означава, че тези полици не участват в отчета, докато не се въведе цена.",
    "profits.saved": "Запазено на този компютър",
    "profits.unsaved": "Не е запазено - натиснете Изчисли",
    "profits.calculate": "Изчисли",
    "profits.period": "Период",
    "profits.day": "Ден",
    "profits.month": "Месец",
    "profits.custom": "По избор",
    "profits.today": "Днес",
    "profits.thisMonth": "Този месец",
    "profits.previousPeriod": "Предишен период",
    "profits.nextPeriod": "Следващ период",
    "profits.from": "От",
    "profits.to": "До",
    "profits.days": "дни",
    "profits.totalIncome": "Общ приход",
    "profits.totalIncomeHint":
      "Цената на всяка отчетена полица, без анулираните, изтритите и тези без цена на Булинс.",
    "profits.bulinsPayment": "Плащане към Булинс",
    "profits.bulinsPaymentHint":
      "Цената на Булинс за всяка отчетена полица минус малката печалба за нейния вид и продължителност.",
    "profits.profit": "Чиста печалба",
    "profits.profitHint":
      "Базова цена на застраховката минус цена на Булинс плюс малката печалба, за всяка отчетена полица.",
    "profits.calcHint":
      "Чиста печалба = базова цена на застраховката - цена на Булинс + малката печалба, а плащането към Булинс = цена на Булинс - малката печалба, тоест базовата цена = плащане към Булинс + чиста печалба. За полиците на място се използва цената на място, а за брокерските - брокерската цена.",
    "profits.scopeHint":
      "Броят се само полиците по граничната тарифа. Полица, платена в лири, се отчита в евро по тарифата на своя клон, заедно с евровите. Анулирана полица се брои само когато брокерът я плаща (по вина на брокера): останалата такса е приход и към Булинс не се плаща нищо за нея. Върнатите анулирания, изтритите полици и медицинските и гражданските застраховки не участват в цифрите. Касовите разходи и предадените пари за периода са в отделна секция по-долу и не променят печалбата.",
    "profits.walkIn": "На място",
    "profits.broker": "Брокер",
    "profits.walkInProfit": "Чиста печалба на място",
    "profits.walkInProfitHint":
      "Цена на място минус цена на Булинс плюс малката печалба, за всяка отчетена полица на място.",
    "profits.brokerProfit": "Чиста печалба от брокери",
    "profits.brokerProfitHint":
      "Брокерска цена минус цена на Булинс плюс малката печалба, за всяка отчетена брокерска полица.",
    "profits.channel": "Канал на плащане",
    "profits.byChannel": "По канал на плащане",
    "profits.policies": "Полици",
    "profits.policiesHint":
      "Анулираните, изтритите и полиците без цена на Булинс не се броят.",
    "profits.unpriced":
      "{n} полици в периода нямат цена на Булинс за своя вид и продължителност и не участват в нито една цифра.",
    "profits.refunded":
      "{n} анулирани полици в периода са върнати изцяло (без вина или по вина на служителя) и не се броят.",
    "profits.otherCurrency":
      "{n} полици в периода са в друга валута без цена в евро в тарифата на клона им и не са включени.",
    "profits.otherKind":
      "{n} медицински / граждански застраховки в периода не участват в справката: цената им се въвежда ръчно, не по граничната тарифа.",
    "profits.dailyReport": "Дневен отчет",
    "profits.monthlyReport": "Месечен отчет",
    "profits.statistics": "Статистика",
    "profits.byType": "По вид превозно средство",
    "profits.byDuration": "По продължителност",
    "profits.margin": "Марж",
    "profits.bestDay": "Най-добър ден",
    "profits.bestMonth": "Най-добър месец",
    "profits.sellingDays": "Дни с продажби",
    "profits.avgProfitPerPolicy": "Средна чиста печалба на полица",
    "profits.avgIncomePerPolicy": "Среден приход на полица",
    "profits.avgProfitPerDay": "Средна чиста печалба на ден с продажби",
    "profits.refresh": "Опресни",
    // Разходите и предадените пари в периода. Идват от GET /reports/cash-outflow
    // и се показват до цифрите за печалбата - никога не се приспадат от тях:
    // разходът е похарчени пари, а предаването е пари, които са у човек.
    "profits.cashSection": "Разходи и предадени пари",
    "profits.cashHint":
      "Какво е излязло от клоновете в този период, до печалбата, която са направили. Разход са парите, изразходвани на ръка от касата на клона; върнатата сума за анулирана или изтрита полица също намалява касата, но е движение по полица, а не разход, и не се брои тук. Предаването е кеш, който е у човек - излиза от касата, без да е изразходван - и цифрите показват колко от него още не е върнато.",
    "profits.expenses": "Разходи",
    "profits.expensesHint":
      "{n} разхода в периода. Пари, изразходвани на ръка от касата на клона; върнатите суми за анулирани или изтрити полици не се броят.",
    "profits.handedOverCash": "Предадени пари",
    "profits.handedOverCashHint":
      "{n} предавания в периода. Пари, предадени на човек от касата на клона или от кеша от брокери, независимо дали са върнати.",
    "profits.cashReturned": "Върнати",
    "profits.cashReturnedHint":
      "{n} връщания в периода. Пари, дошли обратно от предаване - в касата или направо във фирмената банкова сметка.",
    "profits.stillHandedOver": "Още предадени",
    "profits.stillHandedOverHint":
      "Частта от предаванията на този период, която още не е върната, без значение в кой период се връщат парите.",
    "profits.cashUndone":
      "{n} предавания в периода са изтрити, вместо върнати: {amount} са се върнали и не се броят.",
    "profits.brokerHandovers": "Предадени от брокери",
    "profits.brokerHandoversHint":
      "{n} предавания от брокери в периода. Пари, платени от брокер на собственика от баланса му - те не са излизали от касата на клон, затова са отделно.",
    "profits.cashByBranch": "Разходи и предадени пари по клонове",
    "profits.cashEmpty": "В този период няма разходи и предадени пари.",
    "profits.cashNoBranch": "Без клон",
    "profits.cashOtherCurrency":
      "{n} разхода и предавания в периода са в друга валута и не са включени.",

    // Парите, дошли от брокери, вързани за ПЕРИОДА НА ФАКТУРИРАНЕ, за който е
    // направено плащането (GET /reports/bill-payments). Четат се до печалбата на
    // избрания период - никога не се смесват с нея.
    "profits.inflowSection": "Парични постъпления по период на фактуриране",
    "profits.inflowHint":
      "Какво са платили брокерите за даден период на фактуриране, четено до печалбата на периода. Всяко плащане принадлежи към периода на сметката, която урежда (или, без сметка, към периода на своя ден), така че остава в този период независимо кога е платено. Кредит от предаване, приложен към сметка, е парите на самото предаване и не се брои два пъти.",
    "profits.inflowTotal": "Постъпления",
    "profits.inflowTotalHint":
      "{n} плащания за периодите на избрания диапазон.",
    "profits.inflowCash": "В брой в клон",
    "profits.inflowCashHint": "{n} плащания, взети в клон.",
    "profits.inflowHandover": "Предаване на собственика",
    "profits.inflowHandoverHint": "{n} предавания, платени на собственика.",
    "profits.inflowByPeriod": "Постъпления по период на фактуриране",
    "profits.inflowPeriod": "Период на фактуриране",
    "profits.inflowPayments": "Плащания",
    "profits.inflowEmpty":
      "Няма плащане на брокер за периодите на избрания диапазон.",
    "profits.inflowOtherCurrency":
      "{n} плащания на периода са в друга валута и не са включени.",

    // Админ > Служители > Статистика на служителите: колко застраховки е
    // създал всеки служител на смяна (дневна/нощна) и средните стойности за
    // всяка. Отчетът се отваря с бутон в раздела Служители.
    "nav.employeeStatistics": "Статистика на служителите",
    "employeeStats.back": "Обратно към служителите",
    "employeeStats.hint":
      "Колко застраховки е създал всеки служител на смяна, с отделени дневна и нощна смяна. Смяната е поредица от застраховки на един служител: тя свършва с последната му застраховка преди по-дълга пауза, затова краят е около 19:30 / 07:30, но не точно.",
    "employeeStats.from": "От",
    "employeeStats.to": "До",
    "employeeStats.previousPeriod": "Предишен период",
    "employeeStats.nextPeriod": "Следващ период",
    "employeeStats.last7": "Последните 7 дни",
    "employeeStats.yesterday": "Вчера",
    "employeeStats.thisMonth": "Този месец",
    "employeeStats.refresh": "Обнови",
    "employeeStats.shiftHours": "Часове на смените",
    "employeeStats.shiftHoursHint":
      "Двата часа само решават дали една смяна се брои за дневна или нощна: всяка поредица се определя по това къде попадат повечето ѝ застраховки. Пауза, по-дълга от минутите по-долу, приключва смяната и следващата застраховка започва нова.",
    "employeeStats.dayStart": "Начало на дневната",
    "employeeStats.nightStart": "Начало на нощната",
    "employeeStats.gap": "Смяната свършва след (минути)",
    "employeeStats.badDayHour":
      "Дневната смяна трябва да започва в час от денонощието (ЧЧ:ММ).",
    "employeeStats.badNightHour":
      "Нощната смяна трябва да започва в час от денонощието (ЧЧ:ММ).",
    "employeeStats.sameHours":
      "Нощната смяна трябва да започва в различен час от дневната.",
    "employeeStats.hourOrder":
      "Нощната смяна трябва да започва след дневната - дневната не може да минава през полунощ.",
    "employeeStats.badGap":
      "Краят на смяната трябва да е цяло число минути между 15 и 1440.",
    "employeeStats.dayShift": "Дневна смяна ({window})",
    "employeeStats.nightShift": "Нощна смяна ({window})",
    "employeeStats.bothShifts": "Двете смени",
    "employeeStats.policies": "Застраховки",
    "employeeStats.policiesHint":
      "Изтритите застраховки не се броят; анулираната се брои, защото е била създадена.",
    "employeeStats.employees": "Служители",
    "employeeStats.shifts": "Смени",
    "employeeStats.shiftsHint":
      "Поредица от застраховки на един служител. Това е базата на средното на смяна.",
    "employeeStats.shiftSpan": "Смяна",
    "employeeStats.avgPerShift": "Средно на смяна",
    "employeeStats.avgPerShiftHint":
      "Застраховки, разделени на изработените смени.",
    "employeeStats.avgPerWorker": "Средно на служител",
    "employeeStats.avgPerDay": "Средно на ден",
    "employeeStats.avgPerWorkerDay": "Средно на служител-ден",
    "employeeStats.avgPerWorkerDayHint":
      "Застраховки, разделени на (служители x дни от периода) - един и същ човек в един и същ ден се брои веднъж.",
    "employeeStats.perEmployee": "По служители",
    "employeeStats.perDay": "По дни",
    "employeeStats.employee": "Служител",
    "employeeStats.day": "Дневна",
    "employeeStats.night": "Нощна",
    "employeeStats.avgShiftColumn": "Средно / смяна",
    "employeeStats.avgDayColumn": "Средно / ден",
    "employeeStats.empty": "В този период няма създадени застраховки.",
    "employeeStats.footnote":
      "Смяната свършва с последната застраховка преди пауза, по-дълга от зададената по-горе, а следващата застраховка започва нова. Поредицата е дневна или нощна според това къде попадат повечето ѝ полици; нощна, започнала преди дневната, се отнася към предишния ден.",

    // Админ > Служители: месечната ведомост. Основната заплата, грешките и
    // историята са на сървъра (Requests/Payroll.js), така че всеки админски
    // компютър показва едни и същи суми. Заплатеният месец е календарният месец.
    "nav.employees": "Служители",
    "salary.hint":
      "Какво плаща клонът на служителите си по застраховки и на наетите извън него - шофьори, чистачки и други. Заплатите и грешките се пазят на сървъра.",
    "salary.cycleHint":
      "Заплатите се изплащат с месец назад: през декември се плаща ноемврийската. Заплатеният месец е календарният месец - от 1-о до последното му число - а грешките започват от нула на 1-о. Натиснете карта, за да запишете грешка, сумата - за да смените основната заплата, а реда с грешките - за историята.",
    "salary.cardHint": "Натиснете, за да запишете грешка",
    "salary.editBaseHint": "Натиснете, за да смените основната заплата",
    "salary.lastMistake": "Последна",
    "salary.kindWorker": "Служител по застраховки",
    "salary.kindEmployee": "Външен служител",
    "salary.addEmployee": "Добави служител",
    "salary.employeeName": "Име",
    "salary.employeeNameHint": "Иван Петров",
    "salary.position": "Длъжност",
    "salary.positionHint": "Шофьор, чистачка, касиер, ...",
    "salary.employeeAdded": "{n} е добавен към ведомостта",
    "salary.employeeRemoved": "{n} е премахнат от ведомостта",
    "salary.removeEmployeeConfirm":
      "Да се премахне ли {n} от ведомостта? Историята на заплатата се запазва.",
    "salary.removeEmployee": "Премахни служителя",
    "salary.removeFromPayroll": "Премахни от ведомостта",
    "salary.untrackWorkerConfirm":
      "Да се премахне ли {n} от ведомостта? Акаунтът остава активен и нищо не се изтрива - спира само проследяването на заплатата.",
    "salary.previousPeriod": "Предишен месец",
    "salary.nextPeriod": "Следващ месец",
    "salary.currentPeriod": "Плащан месец",
    "salary.currentShort": "текущ",
    "salary.employeesCount": "Хора",
    "salary.employeesCountHint": "Служители и външни хора във ведомостта.",
    "salary.basePayroll": "Основни заплати",
    "salary.basePayrollHint": "Основните заплати за месеца, преди грешките.",
    "salary.mistakeTotal": "Грешки",
    "salary.mistakeTotalHint": "Колко отнемат грешките за месеца.",
    "salary.toPay": "За плащане",
    "salary.toPayHint":
      "Основни заплати минус грешките за месеца и вече платеното.",
    "salary.baseSalary": "Основна заплата",
    "salary.mistakes": "Грешки",
    "salary.deductions": "Отнети",
    "salary.net": "За плащане",
    "salary.noMistakes": "Няма грешки",
    "salary.mistakeOne": "1 грешка",
    "salary.mistakeMany": "{n} грешки",
    "salary.addMistake": "Добави грешка",
    "salary.mistakeAmount": "Сума",
    "salary.mistakeReason": "Причина",
    "salary.mistakeReasonHint": "Какво се е случило",
    "salary.mistakeDate": "Дата",
    "salary.noReason": "Без посочена причина",
    "salary.removeMistake": "Премахни грешката",
    "salary.removeConfirm": "Да се премахне ли грешката от {v} на {u}?",
    "salary.mistakeSaved": "Грешка от {v} е записана за {u}",
    "salary.mistakeRemoved": "Грешката е премахната",
    "salary.baseSaved": "Основната заплата на {u} вече е {v}",
    "salary.history": "История",
    "salary.historyHint":
      "Какво е излязло всеки заплатен месец на този човек. Отворете месец, за да видите грешките му; × връща една от тях.",
    "salary.historyEmpty": "За този човек още няма записан заплатен месец.",
    "salary.periodColumn": "Заплатен месец",
    "salary.barTitle": "Остават {net} от {base}",
    "salary.noEmployees": "Във ведомостта още няма никого.",
    "salary.errAmount": "Въведете сума, по-голяма от нула.",
    "salary.errBase": "Основната заплата трябва да е нула или положителна сума.",
    "salary.errName": "Въведете име.",
    "salary.errPosition": "Въведете длъжност.",

    // Потвърждаване на плащането на заплатен месец: парите излизат от една от
    // касите на клона (офис касата или кеша от брокери) или от банковата сметка и
    // СА разход (POST /admin/payroll/employees/:id/payments). Месецът може да се
    // плаща на ЧАСТИ: всяко плащане избира своя източник, а плащане от кеша от
    // брокери или от банката не докосва касата, но пак се брои за разход на деня.
    "salary.confirmPayment": "Потвърди плащането",
    "salary.confirmPaymentHint":
      "Потвърдете, че заплатата за месеца е платена; записва се като разход от офис касата на клона, кеша от брокери или банковата сметка.",
    "salary.payRest": "Плати остатъка",
    "salary.payTitle": "Потвърждаване на заплата",
    "salary.payInfo": "{name} - {period}: {amount} за плащане.",
    "salary.payAmount": "Сума за плащане сега",
    "salary.payMethod": "Платено от",
    "salary.methodCash": "Офис каса",
    "salary.methodBroker": "Кеш от брокери",
    "salary.methodBank": "Банкова сметка",
    "salary.payExpenseHint":
      "Парите излизат от офис касата на {branch} и се броят за разход на деня. Месецът се отбелязва като платен и не може да се плати втори път.",
    "salary.payBrokerHint":
      "Парите излизат от кеша от брокери на {branch} (пази се отделно от офис касата) и се броят за разход на деня. Месецът се отбелязва като платен и не може да се плати втори път.",
    "salary.payBankHint":
      "Не се докосва каса: парите се плащат от банковата сметка и пак се броят за разход на деня. Месецът се отбелязва като платен и не може да се плати втори път.",
    "salary.payDate": "Платено на",
    "salary.paymentRecorded":
      "{amount} платени на {name}, записани като разход от касата",
    "salary.paymentRecordedBroker":
      "{amount} платени на {name} от кеша от брокери, записани като разход",
    "salary.paymentRecordedBank":
      "{amount} платени на {name} от банковата сметка, записани като разход",
    "salary.paid": "Платено",
    "salary.paidOn": "Платено на {d}",
    "salary.partlyPaid": "Платено частично",
    "salary.paidSoFar": "Платени {paid} - остават {remaining}",
    "salary.paidSummary": "Платено {amount} на {d} от {u}",
    "salary.paidSummaryBroker":
      "Платено {amount} на {d} от {u} от кеша от брокери",
    "salary.paidSummaryBank": "Платено {amount} на {d} от {u} през банката",
    "salary.undoPayment": "Отмени плащането",
    "salary.undoPaymentConfirm":
      "Да се отмени ли плащането на {name} за {period}? Разходът от {amount} се връща в касата, или се премахва, ако банката или кешът от брокери го е платил.",
    "salary.paymentRemoved": "Плащането на {n} е отменено",
    "salary.alreadyPaid": "Заплатата за този месец вече е платена",
    "salary.nothingToPay": "За този месец няма какво да се плати",
    "salary.paymentNotFound": "Плащането на заплатата не е намерено",
    "salary.badPeriod": "Заплатеният месец трябва да е ГГГГ-ММ",
    "salary.overpay": "Сумата е повече от остатъка за плащане за този месец",
    "salary.oneCurrency":
      "Този месец вече се плаща в друга валута. Отменете тези плащания първо.",
    "salary.badMethod": "Изберете откъде се плаща заплатата",

    // Същият раздел „Служители“, видян от СЛУЖИТЕЛ (роля 2): само собственият
    // му баланс за заплатения месец и грешките, които го оформят.
    "salary.ownTitle": "Моят месец",
    "salary.ownHint":
      "Заплатата ви за месеца, който се плаща сега - заплатите се изплащат с месец назад, така че през декември това е ноемврийската. Такса за анулирана застраховка, начислена на вас, се появява тук като грешка, описана с номера на бланката.",
    "salary.ownBalance": "Балансът ви за този месец",
    "salary.ownNetHint":
      "Основна заплата минус грешките за месеца и вече платеното.",
    "salary.ownBase": "Основна заплата",
    "salary.ownMistakes": "Грешки",
    "salary.ownList": "Грешките за този месец",
    "salary.ownNoMistakes": "Няма грешки за този месец.",
    "salary.ownEmptyTitle": "Още няма зададена заплата за вас",
    "salary.ownEmptyHint":
      "Клонът задава заплатата ви. Щом бъде зададена, този месец ще се появи тук.",
    "salary.ownPeriod": "Заплатен месец",
    "salary.ownPaid": "Платено на {d}",
    "salary.ownPaidPartly": "Платени {paid} от {net} досега",

    // Админ > Анулирани: анулациите, изпратени от служители, чакащи решение за
    // таксата и вината.
    "nav.annulled": "Анулирани",
    "annulled.pendingShort": "чака решение",
    "annulled.hint":
      "Всяка анулация, изпратена от служител, чака тук, докато админ реши таксата и кой е виновен. До това решение нищо не се връща, затова застраховката продължава да се брои като обикновена.",
    "annulled.emptyTitle": "Няма какво да се решава",
    "annulled.emptyHint":
      "Застраховка, анулирана от служител, се появява тук на собствена карта.",
    "refunds.heading": "Заявки за връщане на карти - без създадена застраховка",
    "refunds.hint":
      "Тези заявки са платени с карта, но още няма полица. Одобряването връща цялата сума по картата на клиента. Балансът на брокера се намалява с първоначалния кредит плюс невърнатата такса на Stripe.",
    "refunds.kind": "Платена заявка - още без полица",
    "refunds.request": "Заявка #{id} · {amount} {currency} · {broker}",
    "refunds.dates": "Платено {paid} · поискано {asked} от {by}",
    "refunds.reason": "Причина от брокера",
    "refunds.approve": "Одобри пълно връщане",
    "refunds.reject": "Отхвърли",
    "refunds.processing": "Връщането е изпратено към Stripe - обработва се",
    "refunds.failed": "Връщането през Stripe не успя: {message}",
    "refunds.approved": "Пълното връщане е одобрено и изпратено към Stripe.",
    "refunds.rejected": "Заявката за връщане е отхвърлена.",
    "refunds.failedToast": "Действието за връщане не успя.",
    "annulled.count": "Чакащи",
    "annulled.countHint": "Анулации, изпратени от служители и още нерешени.",
    "annulled.prices": "Продажни цени",
    "annulled.pricesHint": "За колко са били продадени полиците в списъка.",
    "annulled.requested": "Изпратена",
    "annulled.requestedBy": "Изпратена от",
    "annulled.suggested": "Предложена такса {fee} - полицата е {state}",
    "annulled.inEffect": "вече в сила",
    "annulled.notInEffect": "още не е започнала",
    "annulled.tax": "Такса за анулиране",
    "annulled.taxHint":
      "Въведете сумата, която се задържа от връщането - произволно число, може и с десетични. Празно поле оставя предложената такса. Без вина такса не се дължи. От връщането се задържа само такса на брокер; таксата на служител се удържа от заплатата му, затова на клиента се връща цялата сума.",
    "annulled.fault": "Виновен",
    "annulled.reason": "Причина за анулирането",
    "annulled.attachments": "Снимки и PDF файлове за тази застраховка",
    "annulled.attachmentsHint":
      "Всички файлове, свързани с полицата. Натиснете файл, за да го отворите, принтирате или изтеглите.",
    "annulled.attachmentOpen": "Отвори, принтирай или изтегли",
    "annulled.attachmentFile": "Файл",
    "annulled.submit": "Потвърди решението",
    "annulled.submitting": "Изпращане…",
    "annulled.decided": "Анулацията е решена",
    "annulled.decidedMistake":
      "Анулацията е решена - {v} е добавено като грешка във ведомостта на {n}",
    "annulled.mistakeNote":
      "Таксата се добавя като грешка във ведомостта на {n}, описана с номера на бланката.",
    "annulled.mistakePending":
      "Чия ведомост ще поеме таксата се проверява при потвърждаването.",
    "annulled.mistakeNoPayroll":
      "{n} не е във ведомостта, затова там не се записва грешка.",
    "annulled.refund": "Връщане",
    "annulled.refundHint": "Какво се връща на този, който е платил полицата.",
    "annulled.cancel": "Откажи",
    "annulled.cancelConfirm":
      "Да се откаже ли анулацията на {b}? Полицата остава точно както е и нищо не се начислява.",
    "annulled.cancelled": "Заявката за анулиране е отказана",
    refresh: "Опресни",

    // Тагове на акаунтите (панел Потребители). Съществуват само готови тагове;
    // списъкът е на сървъра и нищо друго не се приема.
    tags: "Тагове",
    "tag.test": "Тестов",

    // Админ > Диагностика: неуспешните заявки, записани на всеки клиент.
    "diag.title": "Клиентска диагностика",
    "diag.hint":
      "Неуспешни заявки, записани на компютрите (403 и първата успешна заявка след тях), качени веднага щом клиентът достигне сървъра. Стоят тук, докато не ги изтриете.",
    "diag.collect": "Събиране на данни",
    "diag.collectToggle": "Събирай клиентска диагностика",
    "diag.collectHint":
      "Включва или изключва събирането на данни за всички компютри. Докато е изключено, качванията получават отговор, но нищо не се записва: клиентите изхвърлят чакащите отчети, вместо да ги опитват отново. Вече записаните отчети остават за преглед.",
    "diag.collectingOn": "Събирането е включено",
    "diag.collectingOff": "Събирането е изключено - новите отчети се изхвърлят",
    "diag.refresh": "Опресни",
    "diag.download": "Изтегли JSON",
    "diag.clear": "Изтрий всички",
    "diag.clearConfirm":
      "Да се изтрият ли всички запазени клиентски отчети? Първо ги изтеглете, ако все още са ви нужни.",
    "diag.deleted": "Изтрити {n} отчета",
    "diag.empty": "Все още няма запазени клиентски отчети.",
    "diag.failures": "Неуспешни",
    "diag.recoveries": "Възстановени",
    "diag.withRequestId": "С request id",
    "diag.total": "Запазени отчети",
    "diag.clients": "Клиенти",
    "diag.forbidden": "403",
    "diag.all": "Всички статуси",
    "diag.only403": "Само 403",
    "diag.status": "Статус",
    "diag.kind": "Вид",
    "diag.client": "Клиент",
    "diag.requestId": "Request id",
    "diag.uploadIp": "IP при качване",
    "diag.captured": "Записано",
    "diag.details": "Детайли на отчета",
    "diag.serverContext": "Как сървърът вижда заявката",
    "diag.observedIp": "Видян IP",
    "diag.forwardedFor": "X-Forwarded-For",
    "diag.realIp": "X-Real-IP",
    "diag.proxy": "Trust proxy",
    "diag.authPolicy": "Автентикация",
    "diag.rateLimits": "Ограничения на честотата",
    "diag.ipAllowList": "Списък с разрешени IP-та",
    "diag.polling": "Най-натоварени IP/път за последната минута",
    "diag.recentFailures": "Сървърни грешки",
    "diag.localQueue": "Локална опашка на този компютър",
    "diag.flushNow": "Качи сега",
    "diag.flushed": "Качени {n} отчета",
    "diag.queueEmpty": "Няма нищо в опашката на този компютър",
    "diag.copied": "Копирано",
    "diag.copy": "Копирай JSON",
    "diag.noContext": "Сървърният контекст не е наличен",
    "diag.paired": "Свързан с",
    "reconcile.title": "Дневен отчет",
    "reconcile.dropHint": "Пуснете дневния отчет (Excel файл) тук",
    "reconcile.dropHint2": "или щракнете, за да изберете файл",
    "reconcile.noFile": "Няма избран файл",
    "reconcile.run": "Сверка",
    "reconcile.dbDate": "Провери застраховки в базата, създадени от",
    "reconcile.dbDateTo": "до",
    "reconcile.dbDateHint":
      "Използва се за откриване на застраховки, които са в базата, но липсват във файла. Диапазонът се сравнява с датата на създаване на застраховката, а не с началната ѝ дата. Празна дата оставя тази страна на диапазона отворена; изчистете и двете, за да пропуснете проверката.",
    "reconcile.badDate":
      "Въведете пълна дата (дд/мм/гггг) в диапазона.",
    "reconcile.checkedRange": "Проверени застраховки: създадени между",
    "reconcile.checkedRangeFrom": "Проверени застраховки: създадени на или след",
    "reconcile.checkedRangeTo": "Проверени застраховки: създадени на или преди",
    "reconcile.checkedRangeOff":
      "Датата на създаване не се проверява: двете дати са празни, затова не се отбелязва липсваща във файла застраховка.",
    "reconcile.checkedBroker": "Брокер",
    "reconcile.brokerHint":
      "Проверяват се само застраховките на въведения брокер; оставете полето празно, за да се проверяват всички.",
    "reconcile.endNote":
      "Валиден до се сравнява с Начална дата + Срок (дни); разлика от един ден не се брои, а при отчет без колона Срок срокът се взема от двете дати.",
    "reconcile.invalidFile": "Моля, изберете Excel файл (.xlsx, .xlsm и др.)",
    "reconcile.columnsNotFound": "Не са намерени необходимите колони във файла",
    "reconcile.fileRows": "Редове във файла",
    "reconcile.matched": "Напълно съвпадащи",
    "reconcile.missingFromDb": "Липсват в базата",
    "reconcile.missingFromFile": "Липсват във файла",
    "reconcile.mismatches": "Частично несъответствие на данни",
    "reconcile.fileValue": "Файл",
    "reconcile.dbValue": "База",
    "reconcile.row": "Ред във файла",
    "reconcile.allGood": "Всичко съвпада.",
    "reconcile.cardHint": "Щракнете, за да отидете до съответната таблица",
    "reconcile.col.policy": "Номер на полица",
    "reconcile.col.blank": "Бланка №",
    "reconcile.col.from": "Начална дата",
    "reconcile.col.to": "Валиден до",
    "reconcile.col.car": "Номер на автомобил",
    "reconcile.col.vehicle": "Вид превозно средство",
    "reconcile.col.duration": "Срок",
    "reconcile.col.price": "Цена",
    "reconcile.col.author": "Автор",
    "reconcile.col.via": "Създадена чрез",
    "reconcile.via.email": "Имейл",
    "reconcile.via.api": "API",
    "reconcile.via.request": "Брокерска заявка",
    "reconcile.via.walkin": "На място",
    "reconcile.hintTitle": "Колони, които дневният отчет трябва да съдържа",
    "reconcile.hintIntro":
      "Чете се само първият лист. Редът със заглавията може да е навсякъде в първите 50 реда, а заглавията се сравняват без значение от главни и малки букви, интервали и пунктуация. Срок, Цена и Вид превозно средство са незадължителни: отчет без тези колони пак се сверява. Липсващата колона Срок също не е проблем - докато полето Срок е отметнато, стойността му се взема от дните между ВАЛИДЕН ОТ и ВАЛИДЕН ДО, като разлика от един ден се брои за същия срок.",
    "reconcile.hintRequired":
      "Задължителни са само отметнатите полета в „Сравнявай“: изключено поле позволява отчет без неговата колона да се сверява с останалите. Срок, Цена и Вид превозно средство остават незадължителни дори когато са отметнати: липсващата колона Срок се взема от двете дати, липсващата Цена просто не се сравнява, а липсващият вид превозно средство също не се сравнява.",
    "reconcile.hintField": "Поле",
    "reconcile.hintHeaders": "Приети заглавия",
    "reconcile.hintComparedWith": "Сравнява се с",
    "reconcile.hintLayouts":
      "Приемат се два вида - пълен: НОМЕР НА ПОЛИЦА, НОМЕР НА СТИКЕР, ВАЛИДЕН ОТ, ВАЛИДЕН ДО, ДКН; дневник на смяна: № ПОЛИЦА, № БЛАНКА, ДАТА, СРОК, ДКН.",
    "reconcile.hintTerms":
      "Валиден до се взема от ВАЛИДЕН ДО или се изчислява от СРОК: 15D = 15 дни, 1M = 30, 3M = 90, 1Y = 365. Същата колона СРОК се сравнява със срока на застраховката, а когато отчетът няма колона СРОК, се сравняват дните от ВАЛИДЕН ОТ до ВАЛИДЕН ДО (разлика от един ден се допуска, защото отчетите печатат последния валиден ден). Колоната за цена (ЦЕНА, ЗАСТРАХОВАТЕЛНА ПРЕМИЯ, PRICE, …) се сравнява с цената на застраховката. Цената се сравнява само като число - валутата никога не се сравнява. Колоната GF_VEHICLE_TYPE се сравнява с вида превозно средство на застраховката: A = автомобил (automobile / otomobil), B = мотор, C = бус / камион - приемат се и самите думи.",
    "reconcile.hintDates":
      "Датите може да са истински Excel дати или текст 05.10.2026, 05/10/2026 или 2026-10-05. Префиксът „BG/02/FI“ пред номера на полицата се пренебрегва.",
    "reconcile.compareFields": "Сравнявай:",
    "reconcile.compareToggleHint":
      "Изключете поле, за да не се броят разликите в него като несъответствия. Изборът се запомня на този компютър.",
    "reconcile.notCompared": "Не се сравнява",

    "nav.brokers": "Брокери",
    "nav.notifications": "Известия",
    "notif.title": "Известия до брокерите",
    "notif.subtitle":
      "Изпратете едно съобщение до брокерските акаунти - в клиента им, по имейл, или и двете.",
    "notif.compose": "Ново известие",
    "notif.composeHint":
      "Всеки избран получател се записва преди да е изпратено каквото и да е, така че нищо не се губи по пътя.",
    "notif.fieldTitle": "Заглавие",
    "notif.fieldBody": "Съобщение",
    "notif.fieldChannels": "Изпрати като",
    "notif.fieldRecipients": "Получатели",
    "notif.fieldBrokers": "Брокери",
    "notif.fieldOptions": "Опции",
    "notif.fieldPriority": "Приоритет",
    "notif.fieldExpires": "Валидно до (по избор)",
    "notif.titlePlaceholder": "напр. Ново работно време",
    "notif.bodyPlaceholder": "Какво трябва да знаят брокерите...",
    "notif.counter": "{n} / {max} знака",
    "notif.formatHint":
      "Получер, списъци и връзки остават форматирани в имейла и в картата на брокера.",
    "notif.fmtBold": "Получер",
    "notif.fmtItalic": "Курсив",
    "notif.fmtUnderline": "Подчертано",
    "notif.fmtStrike": "Зачертано",
    "notif.fmtBullets": "Списък с точки",
    "notif.fmtNumbers": "Номериран списък",
    "notif.fmtLink": "Вмъкни връзка",
    "notif.fmtClear": "Изчисти форматирането",
    "notif.linkTitle": "Вмъкване на връзка",
    "notif.linkHint":
      "Адресът, който брокерът да отвори. Избраните думи стават връзка; ако нищо не е избрано, връзка става самият адрес.",
    "notif.linkInsert": "Вмъкни връзката",
    "notif.linkInvalid": "Това не е уеб адрес",
    "notif.channelInapp": "В брокерския клиент",
    "notif.channelEmail": "По имейл до всеки регистриран адрес",
    "notif.channelInappShort": "В приложението",
    "notif.channelEmailShort": "Имейл",
    "notif.categoryAll": "Всички акаунти",
    "notif.categoryAllHint": "Всеки активен вход на всеки брокер",
    "notif.categoryPriced": "Акаунти, които виждат цени",
    "notif.categoryPricedHint": "Входове на брокери, които работят с ценоразпис",
    "notif.categoryOwners": "Само собственическите акаунти",
    "notif.categoryOwnersHint":
      "Собственикът на всеки брокер (този, който управлява екипа)",
    "notif.scopeAll": "Всички брокери",
    "notif.scopeSelected": "Само избраните от мен брокери",
    "notif.searchBrokers": "Търсене по име или код",
    "notif.noBrokers": "Няма брокер с това търсене.",
    "notif.selectedCount": "Избрани брокери: {n}",
    "notif.brokerMeta": "{emails} адреса",
    "notif.brokerCutOff": "спрян",
    "notif.brokerSub": "суб-брокер",
    "notif.skipCutOff": "Без спрените (cut-off) брокери",
    "notif.includeSubs": "Включи суб-брокерите",
    "notif.includeSuspended": "Включи спрените акаунти",
    "notif.priorityNormal": "Нормален",
    "notif.priorityImportant": "Важен",
    "notif.important": "важно",
    "notif.reach": "Стига до {accounts} акаунта · {brokers} брокера · {emails} адреса",
    "notif.reachNone": "Никой не отговаря на тези опции",
    "notif.reachEmailOnly":
      "Никой акаунт не отговаря - съобщението излиза само по имейл",
    "notif.reachNoEmail":
      "Никой от тях няма регистриран адрес - махнете „Имейл“ или добавете адрес",
    "notif.reachUnknown": "Изчисляване на получателите...",
    "notif.send": "Изпрати",
    "notif.sent": "Изпратено: {accounts} акаунта, {emails} имейла в опашката",
    "notif.sentEmailOnly": "Изпратено: {emails} имейла в опашката",
    "notif.confirm":
      "Да се изпрати ли до {accounts} акаунта на {brokers} брокера ({emails} имейла)? Няма връщане назад.",
    "notif.confirmEmailOnly":
      "Да се изпрати ли до {emails} адреса на {brokers} брокера? Никой акаунт няма да го види в клиента. Няма връщане назад.",
    "notif.confirmNoReach": "Да се изпрати ли известието сега? Няма връщане назад.",
    "notif.confirmTitle": "Изпращане на известието",
    "notif.titleRequired": "Заглавието е задължително",
    "notif.bodyRequired": "Съобщението е задължително",
    "notif.channelRequired": "Изберете поне един начин за изпращане",
    "notif.brokerRequired": "Изберете поне един брокер",
    "notif.history": "Изпратени известия",
    "notif.historyHint": "Кой го е прочел и как вървят имейлите.",
    "notif.colWhen": "Изпратено",
    "notif.colTitle": "Заглавие",
    "notif.colChannels": "Изпратено като",
    "notif.colRead": "Прочетено",
    "notif.colReadHint":
      "Акаунти, които го отвориха, от всички, до които стигна",
    "notif.colEmails": "Имейли",
    "notif.emailFailed": "{n} неуспешни",
    "notif.emailPending": "{n} в опашката",
    "notif.retryEmails": "Повтори имейлите",
    "notif.retryEmailsHint": "Връща неуспешните адреси в опашката",
    "notif.nothingToRetry": "Няма какво да се повтори",
    "notif.retryStarted": "{n} адреса са в опашката отново",
    "notif.deleteTitle": "Изтриване на известието",
    "notif.deleteConfirm":
      "Да се премахне ли „{title}“ от клиентите на брокерите? Записът кой го е получил остава.",
    "notif.deleted": "Известието е премахнато",
    "notif.historyEmptyTitle": "Още нищо не е изпратено",
    "notif.historyEmptyHint":
      "Известията, които изпратите, се показват тук с данните за доставка.",
    "notif.detailTitle": "Известие",
    "notif.detailAccounts": "Акаунти",
    "notif.detailAccount": "Акаунт",
    "notif.detailSeen": "Прочетено на",
    "notif.detailUnread": "непрочетено",
    "notif.detailEmails": "Имейли",
    "notif.detailAddress": "Адрес",
    "notif.detailStatus": "Статус",
    "notif.detailSent": "изпратен",
    "notif.detailFailed": "неуспешен",
    "notif.detailQueued": "в опашката",
    "notif.detailAttempts": "Опити",
    "notif.detailError": "Последна грешка",
    "nav.myInsurances": "Моите застраховки",
    "nav.clients": "Клиенти",
    "nav.profile": "Профил",
    addInsurance: "+ Нова застраховка",

    loading: "Зареждане…",
    noData: "Няма данни.",
    actions: "Действия",
    unknownBranch: "Неизвестен клон",
    manage: "Управление",
    noUnreadEmails: "Няма нови имейли.",
    unreadEmails: "Непрочетени имейли",

    "presence.none": "Няма онлайн служители",
    "presence.online": "Онлайн",
    "presence.working": "Работи",
    "presence.afk": "Отсъства",

    balance: "Баланс",
    currentCash: "Наличен кеш",
    currentCashHint:
      "Наличният кеш е кешът, който реално е в касата, изчислен от полиците: застраховките на място, платени в брой, от текущата смяна, плюс ръчните увеличения, минус разходите и предадените пари. Картовите плащания, имейл плащанията, финансирани от баланс на брокер, и парите, предадени от брокери (кеш от брокери), се отчитат отделно. Корекцията на полица променя касата точно с новата ѝ цена и не оставя транзакция след себе си.",
    cardBalance: "Баланс карта",
    users: "Потребители",
    brokers: "Брокери",
    brokersHint:
      "Цветове на редовете и клетките: червеникав ред = брокерът няма имейл адрес; розов баланс = отрицателен баланс; жълто-червена отметка при Неактивни = остават под 30 бланки. Администраторите могат да спрат брокер по всяко време с бутона Спри, който блокира новите застраховки за този брокер.",
    clients: "Клиенти",
    movements: "движения",
    admins: "Администратори",
    workers: "Служители",

    "role.1": "Администратор",
    "role.2": "Служител",
    "role.3": "Клиент",
    role: "Роля",
    status: "Статус",

    newUser: "Нов потребител",
    newBroker: "Нов брокер",
    branches: "Клонове",
    newBranch: "Нов клон",
    branchName: "Име на клона",
    branchEnabled: "Активен",
    branchDisabled: "Неактивен",
    branchCreated: "Клонът е създаден",
    branchUpdated: "Клонът е обновен",
    createBranch: "Създай клон",
    editBranch: "Редактирай клон",
    enable: "Активирай",
    disable: "Деактивирай",
    brokerName: "Брокер",
    mainBroker: "Главен брокер",
    brokerAllowNegative: "Приемане на заявки от брокери с отрицателен баланс",
    brokerAllowNegativeHint:
      "Когато е изключено, заявките от брокери, които биха свалили баланса под нула, се отхвърлят, а имейлите от брокери с отрицателен баланс не се показват.",
    cutOff: "Спри",
    brokerCutOff: "Спри",
    brokerCutOffRestore: "Активирай",
    brokerCutOffHint: "Спри новите застраховки за този брокер",
    brokerCutOffSet: "Брокерът е спрян — новите застраховки са блокирани",
    brokerCutOffRestored: "Брокерът е активиран — новите застраховки са разрешени отново",
    brokerNameFilterHint: "Пишете, за да филтрирате брокерите по име",
    brokerNameFilterClear: "Изчисти филтъра по име",
    brokerNameNoMatches: "Няма брокери, отговарящи на „{q}“.",
    userNameFilterHint: "Пишете, за да филтрирате потребителите по потребителско име",
    userNameFilterClear: "Изчисти филтъра по потребителско име",
    userNameNoMatches: "Няма потребители, отговарящи на „{q}“.",
    balanceAsOfDate: "Баланс към края на",
    balanceAsOfHint:
      "Изберете ден, за да видите всеки баланс в този раздел към края на този ден. Оставете полето празно, за да видите днешните стойности.",
    balanceAsOfShowing: "Баланси към края на {date}.",
    balanceAtDate: "Баланс · {date}",
    brokerBalanceAsOfUnsupported:
      "Сървърът още не може да показва баланси за минал ден — показани са днешните стойности.",
    brokersSubtitle:
      "Баланси, партиди бланки и история на плащанията. Кликнете ред, за да отворите регистъра му.",
    brokersSubtitleNoBalance:
      "Партиди бланки, последно плащане и номерът на брокера. От този списък се записват увеличенията и предадените суми.",
    brokersStatCount: "Общо брокери",
    brokersStatBalance: "Общ баланс",
    brokersStatPrepaid: "Общ предплатен баланс",
    brokersStatNegativeTotal: "Общ отрицателен баланс",
    brokerStatusCutOff: "Спрян",
    brokerStatusNoEmail: "Без имейл",
    brokerNoEmailHint:
      "Този брокер няма записан имейл адрес, затова заявки от него не могат да пристигат.",
    brokerInactiveLowHint: "Остават под 30 бланки",
    brokersEmptyTitle: "Още няма брокери",
    brokersEmptyHint:
      "Добавете брокер, за да раздавате бланки и да държите баланса и историята му на едно място.",
    // Broker API (machine credentials) - mirrors the English block.
    brokerApiKeys: "API ключове",
    brokerApiTitle: "API ключове — {name}",
    brokerApiHint:
      "Брокерският API (v1) позволява на клиента на брокера да създава карти за застраховки и анулирания с X-Api-Key. Пази се само хешът на ключа, затова новият ключ се показва веднъж. Ключ се отхвърля от всеки адрес, който не е регистриран по-долу.",
    brokerApiKeysList: "Ключове",
    brokerApiNoKeys: "Още няма API ключове.",
    brokerApiKeyLabel: "Ключ",
    brokerApiKeyLabelPlaceholder: "напр. Брокерски сървър",
    brokerApiKeyScopes: "Права",
    brokerApiStatus: "Статус",
    brokerApiKeyLastUsed: "Последно ползване",
    brokerApiKeyCreated: "Създаден",
    brokerApiKeyNeverUsed: "Не е ползван",
    brokerApiKeyRevokedOn: "отнет на {date} от {user}",
    brokerApiKeyExpiresOn: "изтича на {date}",
    brokerApiActive: "Активен",
    brokerApiRevoked: "Отнет",
    brokerApiExpired: "Изтекъл",
    brokerApiNewKey: "Издай нов ключ",
    brokerApiScopesHint:
      "Отметнати са правата по подразбиране. Експресните поръчки и анулиранията се дават изрично.",
    brokerApiExpiresAt: "Изтича (по избор)",
    brokerApiExpiresHint: "Оставете празно за ключ без срок.",
    brokerApiHidePrices: "Скрий цените за този ключ",
    brokerApiHidePricesHint:
      "Клиентът с този ключ не вижда цени, дори когато брокерът ги вижда.",
    brokerApiIssue: "Издай ключ",
    brokerApiKeyCreatedToast:
      "Ключът е издаден — копирайте го сега, повече не се показва",
    brokerApiRevealTitle: "Нов API ключ — показва се веднъж",
    brokerApiRevealHint:
      "Копирайте ключа сега и го предайте на брокера по сигурен канал. Пази се само хешът му: този текст не може да се покаже отново.",
    brokerApiCopy: "Копирай ключа",
    brokerApiCopied: "Ключът е копиран в клипборда",
    brokerApiCopyFailed:
      "Копирането не успя — маркирайте ключа и го копирайте ръчно",
    brokerApiRevealDismiss: "Копирах го",
    brokerApiRevoke: "Отнеми",
    brokerApiRevokeKeyConfirm:
      "Да се отнеме ли API ключът „{key}“? Всеки клиент с него се отхвърля веднага.",
    brokerApiRevokedToast: "API ключът е отнет",
    brokerApiEdit: "Редактирай",
    brokerApiDelete: "Изтрий",
    brokerApiEditTitle: "Редакция на ключ",
    brokerApiEditHint:
      "Самият ключ остава същият — променя се само какво може да прави, от следващата му заявка нататък.",
    brokerApiEditScopesHint:
      "Отметнете обратно правата, които ключът вече не му трябват. Ключ без права се отхвърля — отнемете го или го изтрийте.",
    brokerApiNoScopes: "Отметнете поне едно право за ключа",
    brokerApiSave: "Запази",
    brokerApiEditSavedToast: "API ключът е обновен",
    brokerApiDeleteKeyConfirm:
      "Да се изтрие ли API ключът „{key}“ за постоянно? Всеки клиент с него се отхвърля веднага и ключът не може да се върне.",
    brokerApiDeletedToast: "API ключът е изтрит",
    brokerApiIps: "Разрешени IP адреси",
    brokerApiIpsHint:
      "Забранено по подразбиране: ключ се отхвърля от всеки адрес, който не е изброен тук. Сървърът на брокера може да извика GET /api/broker/v1/ip, за да види адреса, който ние виждаме.",
    brokerApiIpsEmpty:
      "Няма регистрирани IP адреси — всеки ключ на този брокер се отхвърля.",
    brokerApiIp: "IP",
    brokerApiIpCidr: "IP или CIDR",
    brokerApiIpLabel: "Коментар",
    brokerApiIpLabelPlaceholder: "напр. Продукционен сървър на брокера",
    brokerApiIpKey: "Ключ",
    brokerApiIpKeyAll: "Всички ключове на този брокер",
    brokerApiIpAddedAt: "Добавен",
    brokerApiIpAdd: "Регистрирай IP",
    brokerApiIpAdded: "IP адресът е регистриран",
    brokerApiIpRevokeConfirm:
      "Да се отнеме ли регистрираният адрес {cidr}? Заявките от него се отхвърлят.",
    brokerApiIpRevokedToast: "Регистрираният IP е отнет",
    brokerApiActivity: "Скорошна API активност",
    brokerApiActivityHint:
      "Последните 100 API заявки и откази за този брокер.",
    brokerApiActivityEmpty: "Още няма записана API активност.",
    brokerApiEvent: "Събитие",
    brokerApiRequest: "Заявка",
    brokerApiDetail: "Детайли",
    brokerApiRetry: "Опитайте отново",
    edit: "Редактирай",
    promote: "Повиши",
    suspend: "Спри",
    delete: "Изтрий",
    save: "Запази",
    saveChanges: "Запази промените",
    createUser: "Създай потребител",
    newRole: "Нова роля",
    setBalance: "Задай баланс",

    increase: "Увеличи",
    reduce: "Намали",
    expense: "Разход",
    handOver: "Предай пари",
    handedTo: "Получател",
    handedToPlaceholder: "Име на човека, който взе парите",
    resetTo0: "Завърши смяна",
    amount: "Сума",
    reason: "Причина",
    type: "Тип",
    user: "Потребител",
    created: "Създаден",
    transactions: "Транзакции",
    transactionPolicyCash: "На място в брой",
    transactionPolicyCard: "На място с карта",
    transactionPolicyBroker: "Брокерска полица",
    cashInsurances: "Застраховки в брой (на място)",
    cashInsurancesHint:
      "Полици на място, платени в брой в този офис за избрания ден. Картата „Наличен кеш“ отваря този списък.",

    bankAccount: "Банкова сметка",
    bankAccountHint:
      "Фирмената банкова сметка: кешът, запазен в края на всяка смяна, плюс ръчните увеличения на брокерски баланс в брой (осчетоводяват се в 00:00 на следващия ден), минус предаденото от банката. Вижда се само от администратори. Започва наново всеки месец; старите месеци остават в историята.",
    bankMonthLabel: "Месец: {month}",
    bankAccountMonth: "Банкова сметка — {month}",
    bankBalance: "Баланс в банката",
    bankCashKept: "Наличен кеш в края на смяната",
    bankCashKeptHint:
      "Кешът, запазен при завършване на всяка смяна, от всички офиси.",
    bankBrokerIncreases: "Ръчни увеличения на брокери в брой",
    bankBrokerIncreasesHint:
      "Ръчни увеличения на брокерски баланс, които имат офис. Увеличенията за деня влизат в банката в 00:00 на следващия ден.",
    bankHandedOver: "Предадено от банката",
    bankHandedOverHint:
      "Пари, предадени от фирмената банкова сметка този месец.",
    bankHandOver: "Предай пари от банката",
    bankHandoverRecorded: "Предаването от банката е записано",
    bankHandovers: "Предавания от банката",
    bankHistory: "История по месеци",
    bankMonth: "Месец",
    bankClosingBalance: "Краен баланс",
    annulments: "Анулирания",
    active: "Активни",
    resets: "Нулирания",
    back: "Назад",
    previous: "Предишна",
    next: "Следваща",
    pageOf: "Страница {page} от {total}",
    brokerHistory: "История на баланса",
    brokerHistoryBalanceHint:
      "Балансът на брокера в края на показания период - същата сума, която показва разделът „Брокери“, изчислена от застраховките на брокера и плащанията му. Изберете дата, за да видите баланса за този ден; историята стига до първото движение.",
    startingBalance: "Начален баланс",
    startingBalanceNotSet: "Не е зададен",
    startingBalanceDate: "Дата на началния баланс",
    startingBalanceHint:
      "Балансът на брокера преди създаването на първата му застраховка. Той е основата на баланса, който сървърът преизчислява от тази сума, от всички негови застраховки (анулираните – по тяхната такса за анулиране само когато брокерът я е платил) и от всички негови плащания (увеличения, предадени суми и платени фактури) при всяка промяна.",
    startingBalanceSaved:
      "Началният баланс е запазен — балансът на брокера е преизчислен",
    increaseDate: "Дата и час на увеличението",
    increaseDateHint:
      "Изберете деня и часа (24-часов формат), в които брокерът е предал парите. По-ранен ден е позволен: отчетите за този ден и „Кеш от брокери“ на клона го включват.",
    expenseDate: "Дата и час на разхода",
    handoverDate: "Дата и час на предаването",
    handoverDateHint:
      "Изберете деня и часа (24-часов формат), в които парите са предадени. По-ранен ден е позволен. Само администратор може да променя датата и часа на предаване.",
    balanceAtDayEnd: "Баланс в края на деня",
    balanceAtDayEndHint:
      "Балансът на брокера в края на показания ден: началният баланс плюс всички плащания, минус всички застраховки до този момент.",
    balanceAfter: "Баланс след",
    netChange: "Промяна",
    total: "Общо",
    "movement.policy": "Полица",
    "movement.annulment": "Анулиране",
    "movement.deletion": "Изтриване",
    "movement.price_change": "Промяна на цена",
    "movement.increase": "Увеличение",
    "movement.reduce": "Намаление",
    "movement.adjust": "Корекция",
    "movement.handover": "Предай пари",
    myProfile: "Моят профил",
    myInsurances: "Моите застраховки",

    author: "Автор",
    date: "Дата",
    dateTo: "До",
    dateRangeOrder: "Краят на периода не може да е преди началото му.",
    previousDay: "Предишен ден ({date})",
    nextDay: "Следващ ден ({date})",
    load: "Зареди",
    clear: "Изчисти",
    searchCriteriaRequired:
      "Въведете поне един критерий за търсене (автор, дата, номер на полица, номер на бланка, номер на автомобил, брокер, ID на брокера, начин на плащане или анулирани)",
    searching: "Търсене…",
    searchFound: "Намерени {n} застраховки.",
    searchNoResults: "Не са намерени застраховки.",
    searchUnchanged: "Търсенето приключи — резултатите не са се променили.",
    blankNo: "Бланка №",
    client: "Клиент",
    price: "Цена",
    currency: "Валута",
    payment: "Плащане",
    broker: "Брокер",
    brokerId: "ID",
    brokerIdFilter: "ID на брокера",
    policyNumber: "Номер на полица",
    carNumber: "Номер на автомобил",
    exportExcel: "Експорт Excel",
    rowNo: "№",
    close: "Затвори",
    confirmTitle: "Потвърждение",
    confirmOk: "Потвърди",
    confirmCancel: "Отмени",
    alertOk: "Добре",
    editInsurance: "Редактирай застраховка",
    insuranceUpdated: "Застраховката е обновена",
    userUpdated: "Потребителят е обновен",
  // Задаване на парола (админ > Потребители) и заявките на брокерите за парола.
  setPassword: "Задай парола",
  newPassword: "Нова парола",
  confirmPassword: "Потвърди паролата",
  passwordMismatch: "Двете пароли не съвпадат",
  userPasswordSet: "Паролата е зададена за {u}",
  "passwordRequests.requested": "Заявена",
  "passwordRequests.approve": "Одобри",
  "passwordRequests.reject": "Отхвърли",
  "passwordRequests.hint": "{n} заявки за смяна на парола чакат одобрение.",
  "passwordRequests.empty": "Няма заявки за смяна на парола.",
  "passwordRequests.approvedToast": "Заявката за парола е одобрена за {u}",
  "passwordRequests.rejectedToast": "Заявката за парола е отхвърлена за {u}",
  "passwordRequests.rejectConfirm":
    "Да се отхвърли ли заявката за смяна на парола на {u}?",
  // Панел „Потребители“: саморегистрираният брокерски профил чака одобрение, а
  // брокерът, който е написал, трябва вече да съществува (одобрението само свързва).
  approveUser: "Одобри",
  userApproved: "Одобрен и свързан с {broker}",
  brokerOwner: "Собственик",
  requestedBroker: "Заявен брокер",
  requestedBrokerNoMatch: "няма такъв брокер — създайте го първо",
    userRoleUpdated: "Ролята е обновена",
    userSuspended: "Потребителят е спрян",
    userDeleted: "Потребителят е изтрит",
    userRestored: "Потребителят е възстановен",
    deleteUserConfirm:
      "Да се изтрие ли потребител {u}? Акаунтът се запазва в базата данни и администратор може да го възстанови, но той вече не може да влиза.",
    restoreUserConfirm:
      "Да се възстанови ли потребител {u}? Акаунтът ще може да влиза отново и ще се появи в списъка с потребители.",
    deletedUsers: "Изтрити потребители",
    userCreated: "Потребител {u} е създаден",
    registrationFailed: "Регистрацията не успя",
    currentCashIncreased: "Наличният кеш беше увеличен",
    currentCashReduced: "Наличният кеш беше намален",
    cashHandedOver: "Парите са предадени",
    recordExpense: "Записване на разход",
    handOverCash: "Предаване на пари",
    handoverStats: "Статистика на предаванията",
    handoverStatsHint:
      "Пари, предадени на човек и още невърнати в каса, в кеша от брокери на клона или във фирмената банкова сметка. Стойностите обхващат всички клонове и всички брокери; списъкът под избора на дата показва клона на всяко предаване от този ден.",
    handoverGroupHandedOver: "Предадено",
    handoverGroupReturns: "Връщания и отмени",
    handoverGroupOutstanding: "Все още предадено",
    handedOverFromDrawer: "От офис касата",
    handedOverFromDrawerHint:
      "Предавания в брой, записани с бутона „Предай пари“, взети от наличния кеш на клона.",
    handoverPool: "Вземи парите от",
    handoverPoolDrawer: "Наличен кеш (офис каса)",
    handoverPoolBroker: "Кеш от брокери",
    handoverPoolDrawerShort: "Каса",
    handoverPoolBrokerShort: "Кеш от брокери",
    handedOverFromBrokerCash: "От кеш от брокери",
    handedOverFromBrokerCashHint:
      "Предавания, записани с бутона „Предай пари“, взети от кеша от брокери на клона (пари, предадени от брокерите, пазени отделно от касата).",
    returnedToBrokerCash: "Върнато в кеша от брокери",
    returnedToBrokerCashHint:
      "Отменени предавания, чиито пари са върнати в кеша от брокери на клона.",
    handoverBrokerCashOutstanding: "Кеш от брокери, който все още е предаден",
    handoverBrokerCashOutstandingHint:
      "Активни предавания, взети от кеша от брокери, минус вече върнатите в него или в банката.",
    handoverReturnedToBrokerCash: "Върнато в кеша от брокери",
    undoHandoverBrokerCash:
      "Кеш от брокери (обратно при брокерските пари)",
    handedOverFromBrokerBalance: "От баланс на брокер",
    handedOverFromBrokerBalanceHint:
      "Предавания, записани в историята на брокерски баланс (брокерът е платил директно на собственика).",
    returnedToDrawer: "Върнато в офис касата",
    returnedToDrawerHint:
      "Отменени предавания, чиито пари са върнати в наличния кеш на клона.",
    returnedToBank: "Върнато във фирмената банкова сметка",
    returnedToBankHint:
      "Отменени предавания, изпратени директно във фирмената банка; не е пипана каса.",
    handoverUndone: "Отменени предавания",
    handoverUndoneHint:
      "Изтрити записи за предаване от съответния регистър (кеш и брокерски баланс). Парите им вече са сторнирани.",
    handoverCashOutstanding: "Кеш, който все още е предаден",
    handoverCashOutstandingHint:
      "Активни предавания, взети от офис касата, минус сумите, вече върнати в касата или в банката.",
    handoverBalanceOutstanding: "Брокерски баланс, който все още е предаден",
    handoverBalanceOutstandingHint:
      "Активни брокерски предавания. Отменят се от историята на брокерския баланс.",
    handedOverCashSection: "Предадени пари в брой",
    handedOverCashDayHint:
      "Показани са само предаванията, записани на избрания ден. Изберете друг ден, за да видите (или отмените) по-старо предаване.",
    handoverReturn: "Връщане на предаване",
    handoverReturnedAmount: "Върнато",
    handoverRemaining: "Остава",
    undoHandover: "Отмени предаване",
    undoHandoverTitle: "Отмяна на предаване #{i}",
    undoHandoverDestination: "Къде отиват парите",
    undoHandoverDrawer: "Офис каса (увеличава наличния кеш)",
    undoHandoverBank: "Фирмена банкова сметка (без промяна в касата)",
    undoHandoverReason: "Бележка (по избор)",
    undoHandoverSubmit: "Върни парите",
    handoverReturnedToDrawer: "Върнато в офис касата",
    handoverReturnedToBank: "Върнато във фирмената банкова сметка",
    expenseRecorded: "Разходът е записан",
    currentCashReset:
      "Наличният кеш, балансът на картата и кешът от брокери бяха нулирани",
    documentArchiveDone: "Архивирани {files} документа в {folder}",
    transactionUpdated: "Транзакцията е обновена",
    editTransaction: "Редактирай транзакция",
    deleteTransaction: "Изтрий транзакция",
    deleteTransactionConfirm:
      "Да се изтрие ли транзакция #{i} ({t} {a} {c} - {r})? Тя ще остане в базата данни, но ще бъде скрита от регистъра, а сумата ѝ ще бъде сторнирана.",
    transactionDeleted: "Транзакцията е изтрита",
    resetConfirm:
      "Да се нулират ли наличният кеш и балансът на картата на този клон? Кешът от брокери за периода се записва като задържан и започва нов период.",
    fixShift: "Поправи забравена смяна",
    fixShiftTitle: "Затвори забравена смяна",
    fixShiftHint:
      "Смяната се затваря в края на избрания ден (23:59:59, полунощ). Наличният кеш, балансът на картата и кешът от брокери се разделят по време на движенията: сумата, която всеки е държал в полунощ, се записва като приключена смяна, а всичко след полунощ — включително днешните застраховки — остава в текущите баланси.",
    fixShiftDate: "Дата на смяната",
    fixShiftSubmit: "Затвори смяната в полунощ",
    fixShiftConfirm:
      "Да се затвори ли смяната на {date} в {cutoff}?\n\nЗадържани от приключената смяна:\nКеш: {keptCash}\nКарта: {keptCard}\nКеш от брокери: {keptBroker}\n\nОстава в текущите баланси:\nКеш: {remainCash}\nКарта: {remainCard}\nКеш от брокери: {remainBroker}",
    fixShiftDone:
      "Смяната на {date} е затворена в полунощ — задържани {keptCash} кеш, {keptCard} карта, {keptBroker} кеш от брокери",
    fixShiftInvalid: "Въведете валидна дата на смяната.",
    fixShiftFuture: "Краят на смяната трябва да е в миналото.",
    fixShiftAlreadyClosed:
      "Смяна вече е затворена в или след този час. Използвайте обикновено „Завърши смяна“.",
    fixShiftCashBelow:
      "Днешният кеш е по-малък от баланса в полунощ за {currency}. Нищо не беше променено — използвайте обикновено „Завърши смяна“.",
    fixShiftCutoffNegative:
      "Кешовият баланс към този час е отрицателен за {currency}. Нищо не беше променено.",
    fixShiftBrokerBelow:
      "Кешът от брокери е по-малък от баланса в полунощ за {currency}. Нищо не беше променено.",
    shiftMissedWarning:
      "За {date} няма записано „Завърши смяна“. Ако служител е забравил да приключи смяната, затворете я сега, за да е верен отчетът за деня.",
    "shiftReminder.title": "Смяната приключва след 5 минути",
    "shiftReminder.body":
      "Не забравяйте да завършите смяната си преди полунощ: отворете „Наличен кеш“ и натиснете „Завърши смяна“.",
    "shiftReminder.remaining": "До полунощ: {time}",
    "shiftReminder.overdue":
      "Полунощ мина — моля, завършете смяната от предната нощ сега.",
    "shiftReminder.endShift": "Завърши смяната",
    "shiftReminder.dismiss": "Затвори",
    "shiftReminder.leaveFormConfirm":
      "Да се напусне ли страницата? Незаписаното във формуляра за застраховка ще бъде загубено. Да се отвори ли „Наличен кеш“, за да завършите смяната?",
    brokerBalanceIncreased: "Балансът на брокера беше увеличен",
    brokerBalanceReduced: "Балансът на брокера беше намален",
    brokerHandoverRecorded: "Предаването е записано",
    brokerCreated: "Брокерът е създаден",
    brokerUpdated: "Брокерът е обновен",
    brokerDeleted: "Брокерът е изтрит",
    brokerRestored: "Брокерът е възстановен",
    deleteBrokerConfirm:
      "Да се изтрие ли брокер {b}? Той се запазва в базата данни и администратор може да го възстанови, но изчезва от списъците и имейлите му вече не се показват. Балансът, бланките и застраховките му остават непроменени.",
    restoreBrokerConfirm:
      "Да се възстанови ли брокер {b}? Той ще се появи отново в списъците със запазения си баланс и бланки.",
    deletedBrokers: "Изтрити брокери",
    editMovement: "Редактирай движение",
    deleteMovement: "Изтрий движение",
    movementUpdated: "Движението е обновено",
    movementDeleted: "Движението е изтрито",
    movementRestored: "Движението е възстановено",
    deletedMovements: "Изтрити движения",
    retiredTag: "Оттеглено",
    retiredTagHint:
      "Оттеглено движение „намаление“/„корекция“. Запазва се само като история и не се брои към баланса на брокера; изтриването му не променя баланса.",
    retiredMovementNote:
      "Оттеглените движения (намаление/корекция) се показват като история, но не се включват в общата сума или баланса. Изтрийте ги, ако вече не са нужни.",
    deleteMovementConfirm:
      "Да се скрие ли това движение? То се запазва в базата данни и може да бъде възстановено; сумата му се връща към баланса на брокера.",
    deleteRetiredMovementConfirm:
      "Да се скрие ли това оттеглено движение? То се запазва в базата данни и може да бъде възстановено. Не се брои към баланса, затова балансът на брокера остава непроменен.",
    restoreMovementConfirm:
      "Да се възстанови ли това движение? Сумата му ще бъде приложена отново към баланса на брокера.",
    restoreRetiredMovementConfirm:
      "Да се възстанови ли това оттеглено движение? То ще се покаже отново, но пак няма да се брои към баланса на брокера.",
    exportFailed: "Експортът не успя",
    balanceUpdated: "Балансът е обновен",
    settingSaved: "Настройката е запазена",
    setBalanceFor: "Задай баланс за",
    deleteConfirm: "Изтриване",
    deleted: "Изтрита",
    deletedBy: "Изтрит от",
    includeDeleted: "Включи изтритите",
    annulledFilter: "Анулирани",
    totalIncludingAnnulled: "Общо (с такса анулирани)",
    deleteInsuranceConfirm:
      "Да се изтрие ли застраховка {b}? Тя ще остане в базата данни, но ще бъде скрита от списъците и справките.",
    deleteInsurance: "Изтрий застраховка",
    insuranceDeleted: "Застраховката е изтрита",
    restore: "Възстанови",
    restoreInsuranceConfirm:
      "Да се възстанови ли застраховка {b}? Нейните суми и балансът на брокера ще бъдат приложени отново и тя ще се появи отново в списъците и справките.",
    insuranceRestored: "Застраховката е възстановена",
    emailClaimed: "Този имейл вече е отворен от друг служител",
    emailConnUnavailable: "Връзката с имейл е недостъпна",
    emailClaimTimeout: "Сървърът не отговори. Опитайте отново.",
    emailSendFailed: "Неуспешно изпращане на имейл",
    emailReplyQueued:
      "Застраховката е запазена. Имейлът с файловете се изпраща отново автоматично",
    emailReplyQueuedTo:
      "Застраховката е запазена. Имейлът с файловете до {email} се изпраща отново автоматично",
    emailReplyFailed:
      "Застраховката е запазена, но имейлът с файловете не можа да бъде изпратен",
    emailReplyFailedTo:
      "Застраховката е запазена, но имейлът с файловете до {email} не можа да бъде изпратен",
    name: "Име",
    rangeStart: "Начало на диапазон",
    rangeEnd: "Край на диапазон",
    inactive: "Неактивни",
    blancBatches: "Партиди бланки",
    addBatch: "+ Добави партида",
    blancCount: "Бланки",
    blancUsed: "Използвани",
    blancSummary: "{t} бланки във всички партиди · {u} използвани · {i} неактивни",
    deleteBatchConfirm: "Да се изтрие ли партида бланки {s}–{e}?",
    batchAdded: "Партидата бланки е добавена",
    batchUpdated: "Партидата бланки е обновена",
    batchDeleted: "Партидата бланки е изтрита",
    autoBatchHint:
      "Добавена автоматично: бланката е била извън партидите на брокера",
    kept: "Задържана",
    cardPayments: "Плащания с карта",
    paymentType: "Начин на плащане",
    "payment.Cash": "В брой",
    "payment.Card": "С карта",
    "payment.Broker": "От баланс на брокер",
    "payment.cardCash": "Карта + кеш",
    clearBalance: "Изчисти баланса",
    clearCardBalanceConfirm:
      "Да се нулира ли балансът на картата? Ще бъде записана задържаната сума.",
    cardBalanceCleared: "Балансът на картата е изчистен",
    cardBalanceTotal: "Баланс карта (всички клонове)",
    cashFromBrokers: "Кеш от брокери",
    cashFromBrokersHint:
      "Пари, предадени от брокери в този клон на избрания ден (увеличения на баланса им). Всяко увеличение се брои за датата и часа, въведени при записването му – историческа корекция остава на своя ден, а не на деня, в който е въведена.",
    unassignedBranch: "(без клон)",

    dailyReport: "Дневен отчет",
    drawers: "Каси",
    insuranceNumberStatistics: "Статистика по брой застраховки",
    insuranceMoneyStatistics: "Статистика по пари от застраховки",
    manualBrokerIncreases: "Ръчни увеличения на кеша към баланса на брокери",
    manualBrokerIncreasesHint:
      "Пари, предадени от брокери на този ден (ръчни увеличения на баланс на брокер). Върнатите суми за анулирани застраховки не се броят.",
    balanceFromBrokerInsurances: "Баланс от брокерски застраховки",
    balanceFromBrokerInsurancesHint:
      "Пари, финансирани от баланс на брокер чрез застраховките, създадени на този ден.",
    balanceFromWalkInsCash: "Баланс от плащания в брой на място",
    balanceFromWalkInsCashHint:
      "Цената на застраховките на място, платени в брой на този ден (анулирана се брои с таксата за анулиране само когато брокер я е платил - такса, начислена на служител, се удържа от заплатата и не се показва като кеш).",
    balanceFromWalkInsCard: "Баланс от плащания с карта на място",
    balanceFromWalkInsCardHint:
      "Цените на всички застраховки на място, платени с карта на този ден, събрани заедно.",
    lastPayment: "Последно плащане",
    totalInsurances: "Общо застраховки",
    brokerInsurances: "Брокерски застраховки",
    walkInInsurances: "Застраховки на място",
    totalDailyBalance: "Общ дневен баланс",
    totalDailyBalanceHint:
      "Цената на всички застраховки, създадени на този ден, независимо от начина на плащане - в брой, с карта или от баланс на брокер. Това е сборът на трите стойности по-долу.",
    availableCash: "Наличен кеш",
    availableCashBranch: "Наличен кеш ({branch})",
    availableCashHint:
      "Кешът на клона за избрания ден: застраховките на място, платени в брой, плюс ръчните увеличения, минус разходите и предадените пари. За днес се показва текущото съдържание на касата, пренесено от последното завършване на смяна. За отминал ден се показва какво е донесла смяната на този ден в касата, така че собственото ѝ \"Завърши смяна\" не го нулира. Връщането на датите назад показва колко кеш е имал всеки ден.",
    countryWideInsurances: "Застраховки в страната",
    countryWideInsurancesHint:
      "Диапазонът на номерата на полиците, издадени в страната за този ден: най-високият номер минус най-ниският. Броят се само граничните застраховки - медицинските и гражданските отговорности не се включват. Полиците по-долу определят краищата на диапазона, така че сгрешен или чужд номер в някой от краищата променя стойността. Щракнете върху номер на полица, за да го копирате.",
    countryWideFromPolicy: "От полица",
    countryWideToPolicy: "До полица",
    countryWideSinglePolicy: "Единствена полица",
    countryWideCopyPolicyHint: "Щракнете, за да копирате номера на полицата",
    countryWidePolicyCopied: "Номерът на полицата е копиран",
    countryWidePolicyCopyFailed: "Номерът на полицата не можа да се копира",
    cardPaymentsHint:
      "Плащания с карта, събрани в този клон на този ден.",
    cardBalanceHint:
      "Цените на застраховките с карта на място, създадени в този клон на избрания ден, събрани заедно (анулирана се брои с цената, на която е продадена). Това са същите пари като „Баланс от плащания с карта на място“ в Дневния отчет, а картата отваря този списък.",
    cardInsurances: "Застраховки с карта (на място)",
    cardInsurancesHint:
      "Застраховки на място, платени с карта в този клон на избрания ден. Картата „Баланс карта“ показва общата им сума и отваря този списък.",
    brokerBalanceTotal: "Общ баланс на брокери",
    brokerBalanceTotalHint:
      "Пари, финансирани от баланс на брокер, в този клон на този ден (застраховки по имейл).",
    totalCashFromBrokers: "Общо кеш от брокери",
    totalCashFromBrokersHint:
      "Пари, предадени от брокери на този ден (увеличения на баланс на брокер). Върнатите суми за анулирани застраховки не се броят.",
    transactionsCashFromBrokers: "Транзакции кеш от брокери",
    brokerCashTransactionsHint:
      "Ръчни увеличения на баланс на брокер, получени в този клон на избрания ден, и парите, излезли от този кеш: предаванията, взети от него, и заплатите, платени от него (изваждат се, така че редовете дават сумата на картата „Кеш от брокери“ по-горе). Всяко увеличение се брои за датата, въведена при записването му, така че историческа корекция се показва на своя ден, а не на деня, в който е въведена.",

    expenses: "Разходи",
    totalExpenses: "Общо разходи",
    expensesHint:
      "Пари, изразходвани от този клон на този ден (записаните с бутона „Разход“). Заплата, платена от банковата сметка или от кеша от брокери, също се брои тук, макар да не е докоснала касата. Върнатите суми за анулирани или изтрити застраховки също намаляват касата, но те са движения по полици, а не пари, изразходвани от клона, и не се броят тук. Преданият на човек кеш (бутонът „Предай пари“) също не се брои: той е излязъл от касата, но клонът не го е изразходвал.",
    dayHandovers: "Предадени пари",
    dayHandoversHint:
      "Пари, предадени на човек от касата на този клон на избрания ден (записаните с бутона „Предай пари“). Те са излезли от касата, но не са разход и не са продажба; отделните предавания са в списъка „Предаден кеш“ по-долу. Предаване, взето от кеша от брокери, е записано при тези пари — в „Кеш от брокери“.",

    annul: "Анулирай",
    annulled: "Анулирана",
    annulPayer: "Таксата се плаща от",
    "annul.payer.broker": "Брокер",
    "annul.payer.worker": "Служител",
    "annul.payer.client": "Клиент - частично връщане, клиентът плаща таксите",
    "annul.payer.none": "Без вина",
    annulNoFault: "Без вина: без такса, възстановява се цялата сума.",
    annulInEffect: "Полицата вече е в сила: предложена такса 9.",
    annulNotInEffect: "Полицата още не е започнала: предложена такса 1.",
    annulFeeKept:
      "Полицата вече има такса - променете я само ако трябва да е друга.",
    annulFee: "Такса",
    annulRefund: "Възстановена сума",
    annulFeeNote:
      "Таксата се въвежда ръчно: 1 (още не е започнала) или 9 (вече е в сила) е само предложение - въведете сумата, която реално взимате. Без вина: без такса. От възстановената сума се задържа само такса на брокер: такса, начислена на служител, се удържа от заплатата му, затова се връща цялата сума и не остава кеш.",
    annulFeeSetNote:
      "Таксата, която оставите тук, се записва точно както е показана и по-късна корекция (начална дата, номер на автомобил...) не я променя.",
    annulFeeInvalid: "Таксата трябва да е неотрицателно число.",
    annulConfirmTitle: "Анулиране на застраховка",
    annulSubmit: "Анулирай застраховката",
    insuranceAnnulled: "Застраховката е анулирана",
    alreadyAnnulled: "Вече е анулирана",
    // Служителят не решава таксата и вината: анулацията му е заявка, която админ
    // решава в раздела „Анулирани“.
    annulRequestHint:
      "Таксата за анулиране и кой е виновен се решават от админ, затова още нищо не се връща. Таксата при вина на служителя се добавя във ведомостта като грешка, описана с номера на бланката.",
    annulRequestSubmit: "Изпрати до админите",
    annulRequestSubmitted: "Застраховката е изпратена за решение за анулиране",
    "add.back": "← Табло",
    "add.title": "Нова застраховка",
    "addAdmin.title": "Нова застраховка (админ)",
    "addAdmin.creationDate": "Дата на създаване",
    "addAdmin.creationDateRequired": "Датата на създаване е задължителна",
    "addAdmin.broker": "Брокер",
    "addAdmin.brokerNone": "— Без брокер (на място) —",
    "addAdmin.brokerNote":
      "Плаща се от баланса на избрания брокер. Балансът на брокера ще бъде намален за избраната дата на създаване.",
    "addAdmin.brokersLoadFailed": "Списъкът с брокери не можа да се зареди",
    "add.policyNumber": "Полица номер",
    "add.blancNumber": "Бланка номер",
    "add.carNumber": "Номер на автомобил",
    "add.carNumberRequired": "Номерът на автомобила е задължителен",
    "add.policyNumberRequired": "Номерът на полицата е задължителен",
    "add.blancNumberRequired": "Номерът на бланката е задължителен",
    "add.policyNumberLength": "Номерът на полицата трябва да е точно 8 символа",
    "add.blancNumberLength": "Номерът на бланката трябва да е точно 6 символа",
    "add.blancNumberInUse":
      "Бланка номер {n} вече е използвана от запазена застраховка",
    "add.policyNumberInUse":
      "Полица номер {n} вече е използвана от запазена застраховка",
    "add.duration": "Срок",
    "add.branch": "Клон",
    "add.vehicleType": "Вид превозно средство",
    "add.kind": "Вид застраховка",
    "kind.border": "Гранична застраховка",
    "kind.medical": "Медицинска застраховка",
    "kind.civil": "Гражданска отговорност",
    "kind.hollow": "Празна застраховка",
    "add.startDate": "Начална дата",
    "add.startDateRequired": "Началната дата е задължителна",
    "add.price": "Цена",
    "add.manualPrice": "Цена (въведена ръчно)",
    "add.manualPriceHint":
      "Медицинските и гражданските застраховки не се таксуват по тарифа - въведете цената ръчно. Номерата и началната дата могат да останат празни.",
    "add.manualPriceRequired": "Въведете цената на тази застраховка",
    "add.hollowHint":
      "Празната застраховка записва само използваната бланка (и брокера, ако бланката е негова) - без цена, срок и номера. Ако е избран брокер, бланката се отчита като използвана от него.",
    "add.priceUnavailable":
      "Няма тарифа за този вид превозно средство и срок - застраховката не може да бъде записана.",
    "add.priceLoading": "Цената още се зарежда - опитайте отново след малко.",
    "add.currency": "Валута",
    "add.cash": "В брой",
    "add.nonTurk": "Не-турчин (+5 €)",
    "add.cardFee": "Такса плащане с карта (+2 €)",
    "add.expressFee": "Експресна такса",
    "add.paidFromBroker":
      "Плаща се от баланса на брокера (имейл полиците не могат да се платят в брой или с карта).",
    "add.submit": "Запиши",
    "add.clear": "Изчисти",
    "add.clearConfirm": "Да се изчисти ли формата? Всички въведени данни и прикачени файлове ще бъдат загубени.",
    "add.saved": "Застраховката е запазена",
    "add.savedTitle": "Застраховката е запазена",
    "add.savedBody":
      "Полица {n} е запазена. Връщате се към имейл картите.",
    "add.autoSaveTitle": "Довършване на полицата",
    "add.autoSaveWaitingPdf": "Изчакване на двата PDF от Bulins…",
    "add.autoSaveWaitingPrice": "Зареждане на тарифата…",
    "add.autoSaveSaving": "Запазване на полицата…",
    "add.autoSaved": "Полица {n} е запазена (в брой).",
    "add.autoSaveNoFacts":
      "Срокът или видът на превозното средство не можаха да се прочетат от Bulins. Проверете ги и натиснете „Запази“.",
    "add.autoSaveNoPrice":
      "Няма тарифа за този срок и вид превозно средство. Проверете ги и натиснете „Запази“.",
    "add.autoSaveTimeout":
      "Двата PDF не пристигнаха навреме. Проверете номерата и натиснете „Запази“.",
    "add.autoSaveManual": "Ще я довърша сам",
    "add.stillSaving":
      "Сървърът все още записва полицата - тя ще се появи в списъка след момент. Можете да продължите със следващата.",
    "add.blancOutsideBatchesConfirm":
      "Този номер на бланка не е в никоя от партидите на брокера. Да се създаде ли застраховката въпреки това? Бланката ще бъде добавена към партидите на брокера и ще бъде означена в розово.",
    "add.blancOfficeConfirm":
      "Този номер на бланка е от партидите на нашия офис. Да се използва ли въпреки това за този брокер?",
    "add.dropArea": "Пуснете файлове тук",
    "add.dropAreaHint": "или щракнете, за да изберете файлове",
    "add.attachedFiles": "Прикачени файлове",
    "add.removeFile": "Премахни",
    "add.printFile": "Принтирай",
    "add.printSuccess": "Изпратено към принтера",
    "add.printFailed": "Принтирането не успя",
    "add.printFailedHint": "отворете файла и го принтирайте оттам",
    // Right-click menu of an attachment: it opens in its own window and/or is
    // printed. `print` is the window toolbar's reprint button.
    "attachments.openWindow": "Отвори в нов прозорец",
    "attachments.openWindowAndPrint": "Отвори в нов прозорец и принтирай",
    "attachments.openExternal": "Отвори с програмата по подразбиране",
    "attachments.windowFailed": "Прозорецът на файла не можа да се отвори.",
    "viewer.fit": "Побери",
    "viewer.resetZoom": "Нулирай мащаба",
    "viewer.zoomIn": "Увеличи",
    "viewer.zoomOut": "Намали",
    "viewer.rotateLeft": "Завърти наляво",
    "viewer.rotateRight": "Завърти надясно",
    "viewer.print": "Принтирай",
    "add.reply": "Отговор",
    "add.replyPlaceholder": "Въведете отговора си…",
    "add.replyButton": "Изпрати отговор",
    "add.replyConfirm": "Да се изпрати ли този отговор до оригиналния подател?",
    "add.replySent": "Отговорът е изпратен",
    "add.replyEmpty": "Първо въведете отговор",
    "add.attachmentsRequired":
      "Прикачете поне един файл, преди да запишете имейл полица. Обратният имейл не може да бъде изпратен без прикачени файлове.",
    "add.replyFailed":
      "Застраховката е запазена, но обратният имейл не беше изпратен: {e}",
    "add.desktopPdfAttached": "PDF от работния плот е прикачен към полицата.",

    // Избор и печат на свидетелството, преди Bulins да се отвори, и панелът,
    // който показва какво е попълнено от скана (или от заявката).
    "pickCert.title": "Изберете свидетелството за регистрация",
    "pickCert.hint":
      "Прегледайте файловете на брокера и отговорете, ако нещо не е наред. Натиснете свидетелството за регистрация, за да го отворите, и после синия бутон „Принтирай“ в прегледа: той отбелязва файла като свидетелство, принтира го и отваря Bulins.",
    "pickCert.zoomHint":
      "Натиснете файл, за да го отворите: снимките се отварят във вградения преглед (увеличение и печат), останалите – в своята програма.",
    "pickCert.selected": "Избрано: {name}",
    "pickCert.chosen": "✓ Свидетелство",
    "pickCert.pickFirst":
      "Първо натиснете прикачен файл, после синия бутон „Принтирай“ в прегледа.",
    "pickCert.open": "Отвори",
    "pickCert.loading": "зарежда…",
    "pickCert.ready": "готово",
    "pickCert.unavailable": "Файлът не можа да бъде зареден. Опитайте отново.",
    "pickCert.checking": "Файлът се чете…",
    "pickCert.printing": "Свидетелството се принтира…",
    "pickCert.printFailed":
      "Свидетелството не беше принтирано. Проверете принтера и опитайте отново.",
    "pickCert.notPrinted": "Печатът беше отказан. Принтирайте свидетелството, за да продължите.",
    "pickCert.opening": "Bulins се отваря…",
    "pickCert.printOpen": "Принтирай и отвори Bulins",
    "pickCert.openWithoutPrint": "Отвори Bulins без печат",
    // Показва се, докато „Пропускане на печата“ е включено: нищо не се принтира,
    // синият бутон само отваря Bulins.
    "pickCert.skipPrintHint":
      "Печатът е пропуснат на този компютър: натиснете файла, после синия бутон, за да отворите Bulins без принтиране.",
    "pickCert.fillMyself": "Ще го попълня сам",
    "pickCert.windowTitle": "Свидетелство за регистрация",
    "bulinsScan.title": "От скана",
    "bulinsScan.requestTitle": "От заявката",
    "bulinsScan.infoTitle": "Инфо",
    "bulinsScan.valuesTitle": "Стойности, попълнени в портала",
    "bulinsScan.fillAgain": "Попълни пак",
    "bulinsScan.clear": "Изчисти попълненото",
    "bulinsScan.hide": "Скрий инфо",
    "bulinsScan.show": "Покажи инфо",
    "bulinsScan.prev": "Предишна страница",
    "bulinsScan.next": "Следваща страница",
    "bulinsScan.saved": "Полицата е записана",
    "bulinsScan.complete": "Маркирай като завършена",
    "bulinsScan.completeHint": "Изтеглени PDF: {n}/2",
    "bulinsScan.completeReady": "Двата PDF са изтеглени",
    "bulinsScan.completeWaiting": "Изтегли двата PDF първо",
    "bulinsScan.charge": "За плащане",
    "bulinsScan.chargeUnavailable": "—",
    "bulinsScan.cardFee": "вкл. +2 € такса карта",
    // Грешките на посещението (кутията на портала и списъкът във формата).
    "bulins.errorsTitle": "Грешки в Bulins",
    "bulins.errorHint":
      "Има нерешена грешка от Bulins: при запис първо ще се поиска потвърждение.",
    "bulins.errorCopy": "Копирай",
    "bulins.errorCopied": "Копирано",
    "bulins.errorDismiss": "Скрий",
    "bulins.errorConfirmTitle": "Грешка в Bulins",
    "bulins.errorConfirm":
      "Има нерешена грешка от Bulins:\n\n{e}\n\nСигурни ли сте, че искате да запишете полицата с нерешена грешка?",
    "bulins.errorSaveAnyway": "Да, запиши въпреки това",
    "bulins.noPolicyNumber":
      "Порталът на Bulins запази полицата, но от нея не дойде номер на полица. Проверете полицата в сайта и въведете номера.",
    // Пътят обратно към портала от формата за застраховка, и имената на
    // стойностите, за които формата за заявка няма етикет.
    "add.openBulins": "Bulins →",
    "add.openBulinsHint":
      "Отворете формата на Bulins отново върху тази страница. Въведеното тук се въвежда и там, а създадената полица попълва празните полета.",
    // Превключвателят в таба „Настройки“, с който стъпката в портала се включва
    // и изключва за този компютър (виж settingsView в WorkPage.js). Докато е
    // изключен, полицата се записва във формата на приложението и не се въвежда
    // в Bulins.
    "bulinsToggle.on": "Bulins: включен",
    "bulinsToggle.off": "Bulins: изключен",
    "bulinsToggle.hint":
      "Включен: полицата се въвежда първо в портала на Bulins. Изключен: формата в приложението записва застраховката, без да я въвежда в Bulins.",
    "bulinsToggle.savedOn": "Формата на Bulins е включена",
    "bulinsToggle.savedOff": "Формата на Bulins е изключена",
    // Табът „Настройки“ (админи и служители), където е превключвателят горе.
    "settings.intro": "Настройки за този компютър. Пазят се само на него.",
    "settings.passwordTitle": "Смяна на парола",
    "settings.passwordHint":
      "Паролата на вашия профил. След смяната всички други сесии на профила се излизат.",
    "settings.currentPassword": "Текуща парола",
    "settings.passwordRequired": "Въведете текущата и новата парола",
    "settings.passwordChanged": "Паролата е сменена",
    "settings.changePassword": "Смени паролата",
    "settings.bulins": "Въвеждай полиците във формата на Bulins",
    "settings.bulinsHint":
      "Включено: полицата се въвежда първо в портала на Bulins, а приложението само записва резултата. Изключено: всяка полица се записва във формата на приложението, без да се въвежда в Bulins.",
    // Самостоятелен режим (само за админи): терминал на втори монитор.
    "settings.autonomous": "Автономен режим",
    "settings.autonomousHint":
      "Включено: сензорен екран за самообслужване на отделен монитор прави застраховката сам - сканът отваря формата на Bulins в сензорен режим, клиентът потвърждава данните, а полицата се печата и записва автоматично. Само за админи.",
    "autonomous.toggle": "Включи автономен режим",
    "autonomous.toggleHint":
      "Пускa застраховката за клиенти на екрана на терминала: сканът отваря сензорно удобната форма на Bulins, попълва я от скана и полицата се печата и записва автоматично.",
    "autonomous.on": "Автономен: включен",
    "autonomous.off": "Автономен: изключен",
    "autonomous.savedOn": "Автономният режим е включен",
    "autonomous.savedOff": "Автономният режим е изключен",
    "settings.autonomousDisplay": "Екран за автономния режим",
    "settings.autonomousDisplayHint":
      "Кой монитор показва терминала. Автоматично избира втория монитор, ако има такъв, иначе основния.",
    "settings.autonomousDisplayAuto": "Автоматично (втори монитор)",
    "settings.autonomousDisplaySaved": "Екранът за терминала е запазен",
    "settings.autonomousCredentials": "Входове в Bulins за терминала",
    "settings.autonomousCredentialsHint":
      "Терминалът влиза в сайта на Bulins сам с избрания запазен вход - включително при първото посещение за деня - и никога не иска ръчен вход, докато има запазен такъв. Запазете толкова входове (потребител + парола), колкото са нужни; те не изтичат и остават на този компютър, докато не бъдат изтрити оттук. След изтриване на последния екранът на терминала отново иска вход.",
    "settings.autonomousLogin": "Вход, с който терминалът влиза",
    "autonomous.credentialsSaved": "Влиза като: {user}",
    "autonomous.credentialsNone": "Няма запазен вход - терминалът го иска на екрана си.",
    "autonomous.credentialsDelete": "Изтрий този вход",
    "autonomous.credentialsDeleted": "Входът на терминала за Bulins е изтрит",
    "autonomous.credentialsUser": "Потребител за Bulins",
    "autonomous.credentialsPass": "Парола за Bulins",
    "autonomous.credentialsAdd": "Запази нов вход",
    "autonomous.credentialsAdded": "Запазен вход: {user}",
    "autonomous.credentialsAddMissing": "Въведете и потребител, и парола",
    "autonomous.credentialsAddFailed": "Входът не можа да бъде запазен",
    "autonomous.credentialsSwitched": "Терминалът вече влиза като {user}",
    // Пропускане на печата (само за админи): приложението пропуска стъпките
    // за печат, които прави само.
    "settings.skipPrinting": "Пропускане на печата",
    "settings.skipPrintingHint":
      "Включено: приложението пропуска стъпките за печат на този компютър - свидетелството не се принтира преди отваряне на Bulins, терминалът не принтира скана, а изтеглените PDF файлове на полицата не се принтират. Бутоните „Принтирай“ принтират, когато ги натиснете. Само за админи.",
    "skipPrinting.toggle": "Включи пропускане на печата",
    "skipPrinting.toggleHint":
      "Пропуска всяка стъпка за печат, която приложението прави само: печата на свидетелството преди отваряне на Bulins, печата на скана в терминала и автоматичния печат на изтеглените PDF файлове на полицата и фактурата.",
    "skipPrinting.on": "Пропускане на печата: включено",
    "skipPrinting.off": "Пропускане на печата: изключено",
    "skipPrinting.savedOn": "Печатът е пропуснат на този компютър",
    "skipPrinting.savedOff": "Печатът отново е задължителен",
    // Принтерът и скенерът по подразбиране (само за админи): принтерът, на
    // който приложението печата, и скенерът, на който терминалът сканира.
    // „Автоматично“ оставя избора на Windows.
    "settings.devices": "Принтер и скенер",
    "settings.devicesHint":
      "Устройствата, които се ползват на този компютър. Промяната важи от следващия печат или скан - без рестартиране. Само за админи.",
    "settings.defaultPrinter": "Принтер",
    "settings.defaultPrinterHint":
      "Където отива всеки печат на приложението (свидетелството, сканът на терминала и изтеглените PDF файлове). „Автоматично“ ползва принтера по подразбиране в Windows.",
    "printer.auto": "Автоматично (в Windows)",
    "printer.saved": "Принтерът е запазен",
    "settings.defaultScanner": "Скенер",
    "settings.defaultScannerHint":
      "Скенерът, от който бутонът „Започни сканиране“ в терминала взима документа. „Автоматично“ ползва първия скенер с плоско стъкло.",
    "scanner.auto": "Автоматично (първия скенер)",
    "scanner.saved": "Скенерът е запазен",
    "scanner.none": "Не е намерен скенер на този компютър",
    // Бланките в принтера на терминала (табът „Настройки“): предварително
    // номерираните празни бланки, заредени в принтера на терминала. Неговата
    // застраховка взима следващия бланк оттам сама (docs/blanc-stack.md). Само
    // за админи.
    "settings.blancStack": "Бланки в принтера на терминала",
    "settings.blancStackHint":
      "Предварително номерираните празни бланки, заредени в принтера на терминала, от най-малкия номер (горния лист). Полицата, която терминалът издава, взима следващия бланк за своя номер на бланка сама, а всяка завършена полица на терминала мести номера с едно напред. Обикновена застраховка от служител не използва бланките. Само за админи.",
    "settings.blancStart": "Начален номер",
    "settings.blancEnd": "Краен номер",
    "blancStack.none": "Няма заредени бланки",
    "blancStack.next": "Следващ бланк: {n} - остават {left} от {total}",
    "blancStack.finished": "Заредените бланки свършиха (последен: {e})",
    "blancStack.saved": "Бланките в принтера са запазени",
    "blancStack.cleared": "Бланките в принтера са изчистени",
    "blancStack.invalid":
      "Въведете началния и крайния номер (крайният да не е по-малък от началния)",
    "blancStack.unavailable": "Бланките се задават само в прозореца на приложението",
    "add.emailInfo": "Имейл",
    "add.emailInfoHint":
      "Покажи заглавието и описанието на имейла в отделен прозорец, за да останат четими, докато формата на Bulins покрива тази страница.",
    "bulinsField.engineNumber": "Номер на двигател",
    "bulinsField.modelYear": "Година на модела",
    "bulinsField.registrationDate": "Първа регистрация",
    "bulinsField.registrationNumber": "Номер на свидетелство за регистрация",
    "bulinsField.vehicleClass": "Клас на превозното средство",
    "bulinsField.fuel": "Гориво",
    "bulinsField.purpose": "Предназначение",
    "bulinsField.engineCapacity": "Обем на двигателя",
    "bulinsField.power": "Мощност (kW)",
    "scans.opened": "Сканът е прочетен — формата за клиент е отворена.",
    "scans.cancel": "Отказ",
    "scans.fill": "Попълни",
    "scans.clear": "Изчисти",
    "scans.cancelPrompt": "Отказ от тази застраховка? Сканът ще остане в Scans и няма да се отвори отново автоматично.",
    "scans.continue": "Продължи работа",
    "scans.recover": "Довърши издадена полица",
    "scans.issuedPrompt": "Полицата вече е издадена в Бул Инс. Да се върнете ли към таблото, за да довършите записа по-късно? Това не анулира полицата.",
    "scans.failed": "Сканът не може да бъде затворен безопасно. Опитайте отново.",
    "scans.mismatch": "Данните от Бул Инс и изтеглените документи не съвпадат. Проверете номерата преди запис.",
    "scans.show": "Покажи талона",
    "scans.source": "От скана",
    "scans.translated": "Превод",
    "scans.default": "Служебна стойност",
    "scans.employee": "Въведено от служител",
    "scans.check": "Проверете стойността",
    "scans.conflict": "Противоречиви преводи. Изберете ръчно",
    "scans.queued": "Има чакащ скан; първо довършете текущото.",
    "scans.openConfirm": "Да се отвори ли формата за сканирания документ?",
    "scans.unreadable": "Сканът не можа да бъде прочетен.",
    "scans.unreadableOpened":
      "Сканът не можа да бъде прочетен — формата за клиент е отворена; попълнете я ръчно.",
    "scans.warningTitle": "Предупреждение за сканирането",
    "scans.warningDecode":
      "Изображението от сканирането не можа да бъде декодирано. OCR прочете оригиналното изображение без откриване, изправяне, разделяне или подобряване — проверете всяко поле.",
    "scans.warningPreprocess":
      "Сканът не можа да бъде подготвен за четене. OCR го прочете без част от подобренията — проверете всяко поле.",
    "scans.warningMultiPage":
      "Това многостранично изображение не можа да бъде изправено автоматично. OCR прочете страниците както са — проверете всяко поле.",
    "scans.warningPlate":
      "QR кодът на талона показва регистрационен номер {qr}, но OCR прочете {ocr}. Проверете номера.",
    "add.emailLost":
      "Този имейл вече не е запазен за вас: бил е взет от друг служител или обработен, докато връзката беше прекъсната.",
    "add.conversationHistory": "Разговор",
    "add.conversationEmpty": "Няма отговори още.",
    "add.conversationLoading": "Зареждане на разговора…",
    "add.conversationUnavailable":
      "По-старият разговор не можа да бъде зареден; цитираните имейли и вашите отговори са показани по-долу.",
    "add.messageFromBroker": "Клиент",
    "add.messageFromEmployee": "Служител",

    "email.noSubject": "(без тема)",
    "email.from": "От:",
    "email.date": "Дата:",
    "email.emptyBody": "(празно съдържание)",
    "email.reply": "Отговор",
    "email.forward": "Препратен",
    "email.threadCount": "{n} имейла",
    "email.replyCount": "{n} отговора",
    "email.replyCountOne": "1 отговор",
    "email.arrived": "Получен {t}",
    "email.waitingNow": "току-що",
    "email.waitingMin": "преди {n} мин",
    "email.waitingHours": "преди {h} ч {m} мин",
    "email.overdue": "Чака повече от 10 минути",
    "email.latestMessage": "Последно съобщение",
    "email.earlierMessage": "Предишен имейл №{n}",
    "email.attachments": "Прикачени файлове",
    "email.noAttachments": "Няма прикачени файлове.",
    "email.attachment": "прикачен файл",
    "email.downloading": "Изтегляне… {percent}%",
    "email.downloadingUnknown": "Изтегляне…",
    "email.downloadRetrying": "Връзката прекъсна — нов опит…",
    "email.downloadFailed": "Изтеглянето не успя — нов опит…",
    "email.downloadTooLarge": "Файлът е твърде голям за изтегляне",
    "email.downloadCompressed": "Компресирано копие",
    "email.downloaded": "Изтеглено",
    "email.zoomIn": "Увеличи",
    "email.zoomOut": "Намали",
    "email.resetZoom": "Нулирай мащаба",
    "email.rotateLeft": "Завърти наляво",
    "email.rotateRight": "Завърти надясно",
    "email.print": "Принтирай снимка",
    "email.printSuccess": "Снимката е изпратена към принтера",
    "email.printCancelled": "Принтирането е отказано",
    "email.printFailed": "Принтирането не успя",
    "email.close": "Затвори",
    "email.markIrrelevant": "Отхвърли тази карта",
    "email.irrelevantConfirm":
      "Да се отхвърли ли тази карта? Нищо не се изтрива: имейлът остава в пощата на офиса, а картата остава в търсенето за днес до 24 часа.",
    "email.irrelevantMarked": "Картата е скрита — остава в търсенето за днес",
    "email.opening": "Отваряне…",
    "email.brokerCodeTitle": "Код на брокер",
    "email.answered": "Отговорено",
    "email.answeredSection": "Отговорени — чакат отговор от брокера",
    "email.lowPrioritySection":
      "Нископриоритетни — отговорени, чакат отговор от брокера",
    "email.lowPriorityAwaiting": "нисък приоритет · чака брокер",
    "email.archiveSection": "Имейли от днес (архив) · {n}",
    "email.archiveHint":
      "Имейли, обработени днес. Щракнете върху имейл, за да го прочетете целия; сървърът ги пази до края на деня, за да могат да се намерят с това търсене.",
    "email.archivedAt": "Обработен {t}",
    "email.archiveCompleted": "Завършен",
    "email.archiveDismissed": "Отхвърлен",
    "email.archiveRead": "Прочетен",

    "email.lowPriorityHidden":
      "{n} нископриоритетни карти са скрити, докато клиентът отговори.",
    "email.answeredAt": "Отговорено {t}",
    "email.awaitingBroker": "чака брокер",
    "email.allAnswered": "Всичко е обработено — чакаме брокерите.",
    "email.searchPlaceholder": "Търсене в имейлите…",
    "email.searchClear": "Изчисти търсенето",
    "email.searchNoResults": "Няма имейли, отговарящи на „{q}“.",

    pricing: "Цени",
    viewPricing: "Преглед/редактиране на цени",
    editPricing: "Редактирай цени",
    vehicleType: "Вид превозно средство",
    duration: "Период",
    days: "дни",
    pricingUpdated: "Цените са обновени",

    "duration.15": "15 дена",
    "duration.30": "1 месец",
    "duration.90": "3 месеца",
    "vehicle.Automobile": "Автомобил",
    "vehicle.Motor": "Мотор",
    "vehicle.Bus": "Бус",
    "vehicle.Trailer": "Ремарке",
    "edit.priceUnavailable":
      "Няма тарифа за този вид превозно средство и срок - цената не е променена.",
    "edit.pricingLoadFailed":
      "Неуспешно зареждане на тарифите - цената не е преизчислена.",

    "outbox.queuedToast":
      "Няма връзка със сървъра. Полицата е запазена на този компютър и ще бъде изпратена автоматично - можете да продължите със следващата.",
    "outbox.deliveredToast": "Чакащата полица е изпратена: {label}",
    "outbox.deliveredReplyFailed":
      "Чакащата полица {label} е запазена, но обратният имейл не беше изпратен: {e}",
    "outbox.failedToast": "Сървърът отхвърли чакащата полица {label}: {e}",
    "outbox.authToast":
      "Сесията изтече - влезте отново, за да се изпратят чакащите полици.",
    "outbox.badgeQueued": "{n} чакащи",
    "outbox.badgeFailed": "{n} неуспешни",
    "outbox.badgeTitle": "Заявки, които чакат изпращане към сървъра",
    "outbox.panelTitle": "Чакащи заявки",
    "outbox.panelHint":
      "Запазени на този компютър. Нов опит на всеки {s} с, докато сървърът отговори - и след рестарт на приложението.",
    "outbox.retryNow": "Опитай сега",
    "outbox.retry": "Опитай",
    "outbox.discard": "Откажи",
    "outbox.discardConfirm":
      "Да се откаже ли тази полица? Тя НЕ е достигнала сървъра и данните и файловете ѝ ще бъдат загубени.",
    "outbox.offline": "Няма връзка със сървъра",
    "outbox.online": "Свързан",
    // Обратни имейли, които сървърът продължава да опитва: застраховката Е
    // запазена, само имейлът с файловете още не е стигнал до брокера.
    "replyEmails.badge": "{n} неизпратени файла",
    "replyEmails.banner":
      "{n} запазена(и) застраховка(и), чиито файлове не са изпратени на брокера.",
    "replyEmails.bannerOpen": "Покажи",
    "replyEmails.bannerHint":
      "Застраховката е запазена. Само имейлът с файловете не е стигнал до брокера - щракнете за подробности или за да спрете опитите.",
    "replyEmails.bannerStoppedHint":
      "Опитите са спрени: файловете трябва да бъдат изпратени ръчно.",
    "replyEmails.pendingTitle": "Обратни имейли, които чакат изпращане",
    "replyEmails.sending": "Нов опит",
    "replyEmails.stopped": "Спряно",
    "replyEmails.soon": "Следващ опит съвсем скоро",
    "replyEmails.nextAttempt": "Следващ опит след {m} мин",
    "replyEmails.attempts": "{n} опит(а)",
    "replyEmails.explain":
      "Застраховката е запазена. Имейлът с файловете още не е стигнал до брокера - изпращането се повтаря автоматично около пет часа, после се спира (можете да го опитате отново от тук или да изпратите файловете ръчно).",
    "replyEmails.reason": "Опитите са спрени: {e}",
    "replyEmails.stoppedToast":
      "Обратният имейл за застраховка {b} не може да бъде изпратен ({e}). Застраховката е запазена - файловете трябва да се изпратят ръчно.",
    "replyEmails.retry": "Опитай отново",
    "replyEmails.cancel": "Спри опитите",
    "replyEmails.cancelHint": "Спри опитите за този имейл",
    "replyEmails.cancelConfirm":
      "Да се спрат ли опитите за този обратен имейл?\n\nЗастраховка {b} вече е запазена на сървъра, но файловете ѝ не са изпратени на {email}. Ще трябва да ги изпратите ръчно - приложението няма да опита отново.",
    "replyEmails.cancelled": "Опитите са спрени - файловете трябва да се изпратят ръчно",
    "replyEmails.pill": "Файловете не са изпратени",
    "replyEmails.pillHint":
      "Застраховката е запазена. Имейлът с файловете не е стигнал до брокера; изпращането се повтаря автоматично около пет часа.",
    "replyEmails.pillStoppedHint":
      "Застраховката е запазена, но имейлът с файловете не можа да бъде изпратен и опитите са спрени. Файловете трябва да се изпратят ръчно.",
    "outbox.nextRetry": "Следващ опит след {s} с",
    "outbox.sendingNow": "Изпращане…",
    "outbox.status.pending": "Чака",
    "outbox.status.sending": "Изпраща се",
    "outbox.status.auth": "Влезте отново",
    "outbox.status.failed": "Отхвърлена",
    "outbox.status.sent": "Изпратена",
    "outbox.attempts": "опити: {n}",
    "outbox.empty": "Няма чакащи заявки.",
    "outbox.emailQueued":
      "Полицата за този имейл чака изпращане и ще бъде изпратена автоматично.",
    // Банер за автоматична актуализация (виж renderUpdateBanner по-долу).
    "update.downloading": "Изтегля се актуализация {version}… {percent}%",
    "update.downloadingUnknown": "Изтегля се актуализация {version}…",
    "update.unknownVersion": "нова версия",
    "update.ready": "Актуализация {version} е готова за инсталиране",
    "update.readyHint":
      "Рестартирайте, за да я приложите сега, или тя ще се инсталира при затваряне на програмата.",
    "update.restartNow": "Рестартирай сега",
    "update.later": "По-късно",
    "update.restarting": "Рестартиране…",
    "update.restartFailed":
      "Рестартирането не успя — затворете и отворете програмата ръчно, за да се приложи актуализацията.",

    // Превод на съобщенията за грешки от сървъра (виж translateError по-долу).
    "err.invalidCredentials": "Грешно потребителско име или парола",
    "err.tooManyLoginAttempts":
      "Твърде много неуспешни опити за вход. Опитайте отново по-късно.",
    "err.usernamePasswordRequired": "Потребителско име и парола са задължителни",
    "err.usernameLength": "Потребителското име трябва да е поне 2 символа",
    "err.passwordLength": "Паролата трябва да е поне 6 символа",
    "err.accountSuspended": "Акаунтът е спрян",
    "err.accountDeleted": "Акаунтът е изтрит",
    "err.branchDisabled": "Този клон е деактивиран",
    "err.branchExists": "Вече съществува клон с това име",
    "err.branchNameRequired": "Името на клона е задължително",
    "err.branchNameLength": "Името на клона трябва да е до 100 символа",
    "err.branchNotFound": "Клонът не е намерен",
    "err.accessDeniedRole": "Отказан достъп: непозната роля",
    "err.usernameExists": "Потребителското име вече съществува",
    "err.blancExists": "Вече съществува застраховка с този номер на бланка",
    "err.blancOutsideBrokerBatches":
      "Този номер на бланка не е в никоя от партидите на брокера",
    "err.blancBelongsToAnotherBroker":
      "Този номер на бланка е в партидите на друг брокер ({broker}). Сменете номера на бланката, за да се запише застраховката.",
    "err.blancBelongsToOffice":
      "Този номер на бланка е от партидите на нашия офис ({broker}). Потвърдете, за да я използвате.",
    "err.insuranceNotFound": "Застраховката не е намерена",
    "err.cannotModifyDeleted": "Изтрита застраховка не може да се редактира",
    "err.cannotAnnulDeleted": "Изтрита застраховка не може да се анулира",
    "err.alreadyAnnulled": "Застраховката вече е анулирана",
    "err.notAnnulled": "Застраховката не е анулирана",
    "err.alreadyAwaitingDecision":
      "Тази застраховка вече чака решение за анулиране",
    "err.notAwaitingDecision":
      "Тази застраховка не чака решение за анулиране",
    "err.decideAnnulmentFailed": "Решението за анулиране не можа да се запише",
    "err.cancelAnnulmentFailed": "Заявката за анулиране не можа да бъде отказана",
    "err.ownSalaryFailed": "Заплатата ви не можа да се зареди",
    "err.onlyAdminAnnulFault":
      "Само администратор може да промени вината на анулирана застраховка",
    "err.onlyAdminRestoreAnnul":
      "Само администратор може да възстанови анулирана застраховка",
    "err.onlyAdminAuthor":
      "Само администратор може да промени автора на застраховка",
    "err.onlyAdminBroker":
      "Само администратор може да промени брокера на застраховка",
    "err.brokerChangeAnnulled":
      "Брокерът на анулирана застраховка не може да се променя",
    "err.authorRequired": "Авторът е задължителен",
    "err.authorNotFound": "Авторът не е намерен",
    "err.emailBrokerOnly": "Имейл полиците се плащат само от баланса на брокера",
    "err.onlyEmailBroker": "Само имейл полици могат да се плащат от баланс на брокер",
    "err.nonTurkWalkInOnly": "Данъкът за чужденци важи само за полици на място",
    "err.adminOnlyKindCreate":
      "Само администратори могат да създават този вид застраховка",
    "err.adminOnlyKindEdit":
      "Само администратори могат да редактират този вид застраховка",
    "err.adminOnlyKindAnnul":
      "Само администратори могат да анулират този вид застраховка",
    "err.hollowAnnul":
      "Празна застраховка не може да се анулира - изтрийте я (така бланката се връща)",
    "err.senderNotBroker": "Подателят на имейла не е свързан с брокер",
    "err.brokerNegativeBalance":
      "Заявката на брокера е отхвърлена: балансът на брокера ще стане отрицателен",
    "err.brokerCutOff":
      "Брокерът е спрян; нови застраховки не могат да се създават, докато брокерът не бъде отново активиран",
    "err.payerInvalid": "Платецът на таксата трябва да е 'брокер', 'служител' или 'без вина'",
    "err.dateFormat": "Датата трябва да е във формат ГГГГ-ММ-ДД",
    "err.creationDateFormat":
      "Датата на създаване трябва да е във формат ГГГГ-ММ-ДД ЧЧ:ММ:СС",
    "err.insufficientCash": "Недостатъчен наличен кеш за намалението",
    "err.invalidDuration": "Невалиден период",
    "err.invalidVehicleType": "Невалиден вид превозно средство",
    "err.userNotFound": "Потребителят не е намерен",
    "err.userNotDeleted": "Потребителят не е изтрит",
    "err.brokerNotFound": "Брокерът не е намерен",
    "err.brokerNotDeleted": "Брокерът не е изтрит",
    "err.brokerApiCidr":
      "Адресът трябва да е IP адрес или CIDR диапазон (напр. 203.0.113.10/32)",
    "err.brokerApiExpires": "Датата на изтичане не е валидна",
    "err.brokerApiKeyNotFound": "API ключът не е намерен за този брокер",
    "err.brokerApiKeyRevoked":
      "Отнет API ключ не може да се редактира — изтрийте го или издайте нов",
    "err.brokerApiScopesRequired": "Нужно е поне едно право (scope)",
    "err.brokerApiIpNotFound": "Регистрираният IP не е намерен",
    "err.brokerDeleted": "Този брокер е изтрит и трябва първо да бъде възстановен",
    "err.clientNotFound": "Клиентът не е намерен",
    "err.transactionNotFound": "Транзакцията не е намерена",
    "err.transactionAlreadyDeleted": "Транзакцията вече е изтрита",
    "err.blancBatchNotFound": "Партидата с бланки не е намерена",
    "err.cannotDeleteSelf": "Не можете да изтриете собствения си акаунт",
    "err.cannotDeleteAdmin": "Администраторски акаунт не може да се изтрие",
    "err.cannotSuspendAdmin": "Администраторски акаунт не може да се спре",
    "err.cannotChangeAdminRole": "Ролята на администратор не може да се промени",
    "err.ownTransactionsOnly": "Можете да редактирате само собствените си транзакции",
    "err.accountNotBroker": "Този акаунт не е свързан с брокер",
    "err.ownBrokerOnly": "Можете да преглеждате само собствения си брокер",
    "err.statusInvalid": "Статусът трябва да е 'активен' или 'спрян'",
    "err.roleInvalid": "Ролята трябва да е 1, 2 или 3",
    "err.nameEmpty": "Името не може да е празно",
    "err.nameRequired": "Името е задължително",
    "err.usernameRequired": "Потребителското име е задължително",
    "err.bodyTextRequired": "Текстът на отговора е задължителен",
    "err.amountPositive": "Сумата трябва да е положително число",
    "err.balanceNonNegative": "Балансът трябва да е неотрицателно число",
    "err.priceNonNegative": "Цената трябва да е неотрицателно число",
    "err.durationPositive": "Периодът трябва да е положително число",
    "err.brokerIdInvalid": "Брокерът трябва да е валиден идентификатор",
    "err.brokerNameExists": "Вече съществува брокер с това име",
    "err.tariffFieldsRequired": "Вид превозно средство, период и цена са задължителни",
    "err.pricingFormat": "Невалиден формат на данните за цените",
    "err.tariffsRequired": "Необходима е поне една тарифа",
    "err.typeInvalid": "Типът трябва да е 'увеличение' или 'намаление'",
    "err.cashTypeInvalid":
      "Типът трябва да е 'увеличение', 'намаление' или 'предаване'",
    "err.usernameBalanceRequired": "Потребителско име и баланс са задължителни",
    "err.noBatch": "Не е подадена партида",
    "err.rangeRequired": "Началото и краят на диапазона са задължителни",
    "err.rangeOrder": "Краят на диапазона трябва да е по-голям или равен на началото",
    "err.rangeTooLarge": "Началото/краят на диапазона е твърде голям",
    "err.rangeWhole":
      "Началото и краят на диапазона трябва да са цели неотрицателни числа",
    "err.nothingToUpdate": "Няма какво да се обнови",
    "err.partInvalid": "Частта трябва да е 'CardPart' или 'BrokerPart'",
    "err.reasonRequired": "Причината е задължителна",
    "err.recipientRequired": "Въведете кой получи парите",
    "err.handoverReturnTooMuch":
      "Сумата е повече от това, което все още е предадено",
    "err.handoverAlreadyReturned":
      "Това предаване вече е върнато изцяло",
    "err.handoverHasReturns":
      "Предаване, което е частично или изцяло върнато, не може да се изтрие; отменете оставащата сума",
    "err.handoverReturnLocked":
      "Връщането на предаване не може да се редактира или изтрива",
    "err.notHandover": "Този запис не е предаване на пари в брой",
    "err.handoverDeleted": "Изтрито предаване не може да бъде върнато",
    "err.amountBelowReturned": "Сумата е под вече върнатата",
    "err.destinationInvalid": "Дестинацията трябва да е 'drawer' или 'bank'",
    "err.handoverTypeFixed":
      "Предаването на пари не може да се превърне в увеличение или разход (или обратното); изтрийте записа и въведете правилния",
    "err.insufficientBrokerCash":
      "Сумата е повече от наличния кеш от брокери на клона",
    "err.handoverPoolFixed":
      "Предаването не може да смени източника си; изтрийте записа и въведете правилния",
    "err.movementNotFound": "Движението не е намерено",
    "err.movementIdInvalid": "Невалидно движение",
    "err.amountNonZero": "Сумата трябва да е число, различно от нула",
    "err.typeEmpty": "Типът не може да е празен",
    "err.movementAlreadyDeleted": "Движението вече е изтрито",
    "err.movementNotDeleted": "Движението не е изтрито",
    "err.sourceInvalid": "Източникът трябва да е 'Card' или 'Broker'",
    "err.failedLoadInsurances": "Неуспешно зареждане на застраховките",
    "err.failedUpdateInsurance": "Неуспешно обновяване на застраховката",
    "err.insuranceNoSaleRow":
      "Тази застраховка няма ред за продажба в историята на брокера; поправете историята, преди да промените цената",
    "err.annulFeeNoFault":
      "Анулиране без вина не може да има такса; изберете брокер или служител като платец, за да начислите такава",
    "err.failedAnnullInsurance": "Неуспешно анулиране на застраховката",
    "err.failedCreateInsurance": "Неуспешно създаване на застраховката",
    errorPrefix: "Грешка",
  },
};

let currentLang = localStorage.getItem("lang") || "bg";
if (!I18N[currentLang]) currentLang = "bg";

function scanControlLabels() {
  return {
    cancelScan: t("scans.cancel"), cancelPrompt: t("scans.cancelPrompt"),
    scanFill: t("scans.fill"), scanClear: t("scans.clear"),
    continueWorking: t("scans.continue"), showScan: t("scans.show"),
    scanned: t("scans.source"), translated: t("scans.translated"), office: t("scans.default"),
    employee: t("scans.employee"), check: t("scans.check"), conflict: t("scans.conflict"),
    warningTitle: t("scans.warningTitle"),
  };
}

// Human wording for a warning that travelled with a scan. The main process
// sends the code and the values (it does not know the worker's language); the
// renderer localises it. Unknown warnings fall back to their own message.
function scanWarningText(warning) {
  const w = warning && typeof warning === "object" ? warning : { message: String(warning || "") };
  const code = String(w.code || "");
  if (code === "image-decode") return t("scans.warningDecode");
  if (code === "scan-preprocess-failed") return t("scans.warningPreprocess");
  if (code === "multi-page-image") return t("scans.warningMultiPage");
  if (code === "plate-mismatch") {
    return fmt(t("scans.warningPlate"), {
      qr: w.qrPlate || "—",
      ocr: w.ocrPlate || "—",
    });
  }
  return String(w.text || w.message || w.code || "");
}

// A scan, or a list of warnings, as [{ code, text, ... }]. The text is what
// the dashboard, the in-app form and the Bulins overlay show.
function scanWarningList(source) {
  const list = Array.isArray(source && source.warnings)
    ? source.warnings
    : Array.isArray(source)
      ? source
      : [];
  return list
    .map((entry) => {
      const warning = entry && typeof entry === "object" ? { ...entry } : { message: String(entry || "") };
      warning.text = scanWarningText(warning);
      return warning;
    })
    .filter((warning) => warning.text);
}

function getLang() {
  return currentLang;
}

function setLang(lang) {
  currentLang = I18N[lang] ? lang : "bg";
  localStorage.setItem("lang", currentLang);
  translatePage();
  // The shift-reminder banner is built in JS, so it is not covered by
  // translatePage(); re-render it in the new language while it is on screen.
  refreshShiftReminder();
  // Same for the auto-update banner, which may be on screen during a download.
  refreshUpdateBanner();
  return currentLang;
}

function toggleLang() {
  return setLang(currentLang === "bg" ? "en" : "bg");
}

function t(key, fallback) {
  const dict = I18N[currentLang];
  if (dict && dict[key] !== undefined) return dict[key];
  if (I18N.en && I18N.en[key] !== undefined) return I18N.en[key];
  return fallback !== undefined ? fallback : key;
}

// Maps the server's English error messages to translation keys, so errors shown
// to the worker follow the selected language as well. Messages that are not
// listed here (or that carry dynamic data) are returned unchanged.

// Machine-readable code the server returns when a broker-linked policy's blanc
// number is not covered by the broker's blanc batches.
const BLANC_OUTSIDE_BROKER_BATCHES_CODE = "BLANC_OUTSIDE_BROKER_BATCHES";

// Machine-readable code the server returns when the blanc belongs to one of the
// office's own crossings (Kap Andreevo / Lesovo). It is not a hard error: the
// client asks for a confirmation and re-sends with ConfirmOfficeBlanc.
const BLANC_BELONGS_TO_OFFICE_CODE = "BLANC_BELONGS_TO_OFFICE";

const SERVER_ERROR_TRANSLATIONS = {
  // Authentication / accounts.
  "Invalid username or password": "err.invalidCredentials",
  "Too many failed login attempts": "err.tooManyLoginAttempts",
  "Username and Password are required": "err.usernamePasswordRequired",
  "Username must be at least 2 characters": "err.usernameLength",
  "Password must be at least 6 characters": "err.passwordLength",
  "Account suspended": "err.accountSuspended",
  "Branch is disabled": "err.branchDisabled",
  "This branch is disabled": "err.branchDisabled",
  "A branch with this name already exists": "err.branchExists",
  "Branch name is required": "err.branchNameRequired",
  "Branch name cannot be empty": "err.branchNameRequired",
  "Branch name must be 100 characters or fewer": "err.branchNameLength",
  "Branch not found": "err.branchNotFound",
  "Access Denied: unknown role": "err.accessDeniedRole",
  "Username already exists": "err.usernameExists",
  "Unauthorized: invalid or expired token": "sessionExpired",
  "Unauthorized: missing token": "sessionExpired",
  Unauthorized: "sessionExpired",
  "Forbidden: insufficient permissions": "accessDenied",
  Forbidden: "accessDenied",

  // Insurances.
  "Insurance with this BlancNumber already exists": "err.blancExists",
  "This blanc number is not in any of the broker's blanc batches":
    "err.blancOutsideBrokerBatches",
  "Insurance not found": "err.insuranceNotFound",
  "Cannot modify a deleted insurance": "err.cannotModifyDeleted",
  "Cannot annul a deleted insurance": "err.cannotAnnulDeleted",
  "Insurance already annulled": "err.alreadyAnnulled",
  "Insurance is not annulled": "err.notAnnulled",
  "Insurance is already awaiting the annulment decision":
    "err.alreadyAwaitingDecision",
  "Insurance is not awaiting the annulment decision":
    "err.notAwaitingDecision",
  "Failed to decide the annulment": "err.decideAnnulmentFailed",
  "Failed to cancel the annulment request": "err.cancelAnnulmentFailed",
  "Failed to fetch your salary": "err.ownSalaryFailed",
  "Only admins can change the fault of an annulled insurance":
    "err.onlyAdminAnnulFault",
  "Only admins can restore an annulled insurance": "err.onlyAdminRestoreAnnul",
  "Only admins can change the author of an insurance": "err.onlyAdminAuthor",
  "Only admins can change the broker of an insurance": "err.onlyAdminBroker",
  // Medical insurance and civil liability are admin-only products
  // (Requests/InsuranceKinds.js on the server): creating, editing and annulling
  // one is refused for workers with these messages.
  "Only admins can create medical insurance": "err.adminOnlyKindCreate",
  "Only admins can create civil liability": "err.adminOnlyKindCreate",
  "Only admins can edit medical insurance": "err.adminOnlyKindEdit",
  "Only admins can edit civil liability": "err.adminOnlyKindEdit",
  "Only admins can annul medical insurance": "err.adminOnlyKindAnnul",
  "Only admins can annul civil liability": "err.adminOnlyKindAnnul",
  "Only admins can create hollow insurance": "err.adminOnlyKindCreate",
  "Only admins can edit hollow insurance": "err.adminOnlyKindEdit",
  "Only admins can annul hollow insurance": "err.adminOnlyKindAnnul",
  // A hollow insurance carries no money at all, so it is deleted (which gives the
  // blanc back) rather than annulled.
  "A hollow insurance cannot be annulled; delete it instead": "err.hollowAnnul",
  "Cannot change the broker of an annulled insurance":
    "err.brokerChangeAnnulled",
  "Author is required": "err.authorRequired",
  "Author not found": "err.authorNotFound",
  "Email policies are paid from the broker balance only": "err.emailBrokerOnly",
  "Only email policies can be paid from a broker balance": "err.onlyEmailBroker",
  // A broker policy can come from an email OR from a BrokerClient request; the
  // server names both the same way, so both spellings translate to one key.
  "Broker policies are paid from the broker balance only": "err.emailBrokerOnly",
  "Only broker policies can be paid from a broker balance": "err.onlyEmailBroker",
  "The non-Turk tax only applies to walk-in policies": "err.nonTurkWalkInOnly",
  "The email sender is not linked to a broker": "err.senderNotBroker",
  "Broker request rejected: negative balance not allowed":
    "err.brokerNegativeBalance",
  "Broker is cut off; new insurances cannot be created until the broker is re-enabled":
    "err.brokerCutOff",
  "Attach at least one file before saving an email policy": "add.attachmentsRequired",
  "payer must be one of 'broker', 'worker' or 'none'": "err.payerInvalid",
  "date must be in YYYY-MM-DD format": "err.dateFormat",
  "CreationDate must be in YYYY-MM-DD HH:MM:SS format": "err.creationDateFormat",
  "BlancNumber is required": "add.blancNumberRequired",
  "PolicyNumber is required": "add.policyNumberRequired",
  "CarNumber is required": "add.carNumberRequired",
  "insufficient current cash for reduction": "err.insufficientCash",

  // Users / brokers / cash.
  "User not found": "err.userNotFound",
  "User is not deleted": "err.userNotDeleted",
  "Broker not found": "err.brokerNotFound",
  "Broker is not deleted": "err.brokerNotDeleted",
  // Broker API credentials (Requests/BrokerApiKeys.js).
  "cidr must be an IP address or CIDR range": "err.brokerApiCidr",
  "expiresAt must be a valid date": "err.brokerApiExpires",
  "API key not found for this broker": "err.brokerApiKeyNotFound",
  "API key not found": "err.brokerApiKeyNotFound",
  "Revoked API key cannot be edited": "err.brokerApiKeyRevoked",
  "At least one scope is required": "err.brokerApiScopesRequired",
  "Registered IP not found": "err.brokerApiIpNotFound",
  "Broker is deleted; it has to be restored first": "err.brokerDeleted",
  "Account deleted": "err.accountDeleted",
  "Client not found": "err.clientNotFound",
  "Transaction not found": "err.transactionNotFound",
  "Transaction already deleted": "err.transactionAlreadyDeleted",
  "Blanc batch not found": "err.blancBatchNotFound",
  "Cannot delete your own account": "err.cannotDeleteSelf",
  "Forbidden: cannot delete an admin": "err.cannotDeleteAdmin",
  "Forbidden: cannot suspend an admin": "err.cannotSuspendAdmin",
  "Forbidden: cannot change the role of an admin": "err.cannotChangeAdminRole",
  "Forbidden: you can only edit your own transactions": "err.ownTransactionsOnly",
  "Forbidden: this account is not linked to a broker": "err.accountNotBroker",
  "Forbidden: you can only view your own broker": "err.ownBrokerOnly",
  "Status must be 'active' or 'suspended'": "err.statusInvalid",
  "role must be 1, 2 or 3": "err.roleInvalid",
  "RoleID must be one of 1 (admin), 2 (worker), 3 (client)": "err.roleInvalid",
  "Name cannot be empty": "err.nameEmpty",
  "Name is required": "err.nameRequired",
  "Username is required": "err.usernameRequired",
  "bodyText is required": "err.bodyTextRequired",
  "amount must be a positive number": "err.amountPositive",
  "balance must be a non-negative number": "err.balanceNonNegative",
  "price must be a non-negative number": "err.priceNonNegative",
  "duration must be a positive number": "err.durationPositive",
  "BrokerId must be a positive integer or null": "err.brokerIdInvalid",
  "Invalid broker id": "err.brokerIdInvalid",
  "A broker with this Name already exists": "err.brokerNameExists",
  "insuranceType, duration, and price are required": "err.tariffFieldsRequired",
  "Invalid pricing data format": "err.pricingFormat",
  "tariffs array is required and must not be empty": "err.tariffsRequired",
  "type must be 'increase' or 'reduce'": "err.typeInvalid",
  "type must be 'increase', 'reduce' or 'handover'": "err.cashTypeInvalid",
  "username and balance are required": "err.usernameBalanceRequired",
  "No batch given": "err.noBatch",
  "RangeStart and RangeEnd are required": "err.rangeRequired",
  "RangeStart and RangeEnd must be non-negative whole numbers": "err.rangeWhole",
  "RangeEnd must be >= RangeStart": "err.rangeOrder",
  "RangeStart / RangeEnd is too large": "err.rangeTooLarge",
  "Nothing to update": "err.nothingToUpdate",
  "part must be 'CardPart' or 'BrokerPart'": "err.partInvalid",
  "reason is required": "err.reasonRequired",
  "recipient is required": "err.recipientRequired",
  "This bill is no longer open for payment": "err.billNotOpen",
  "amount is below what is left to pay": "err.billAmountTooLow",
  "No handover credit available": "err.billsNoCredit",
  "No unpaid bill for this broker": "err.billsNoUnpaid",
  "branch is required for a cash payment": "err.branchRequired",
  "branch is required for a salary payment": "err.branchRequired",
  "The salary of this month has already been paid": "salary.alreadyPaid",
  "There is nothing to pay for this month": "salary.nothingToPay",
  "Salary payment not found": "salary.paymentNotFound",
  "period must be YYYY-MM": "salary.badPeriod",
  "amount exceeds what is still to pay": "salary.overpay",
  "a salary month is paid in one currency": "salary.oneCurrency",
  "method must be 'cash', 'broker' or 'bank'": "salary.badMethod",
  "insufficient cash from brokers for this salary payment":
    "err.insufficientBrokerCash",
  "Only an unpaid bill can skip the cut-off": "err.billSkipOnlyOpen",
  "destination must be 'drawer' or 'bank'": "err.destinationInvalid",
  "amount exceeds the money still handed over": "err.handoverReturnTooMuch",
  "the hand-over has already been fully returned": "err.handoverAlreadyReturned",
  "a hand-over with returns cannot be deleted": "err.handoverHasReturns",
  "a hand-over return cannot be edited or deleted": "err.handoverReturnLocked",
  "transaction is not a hand-over": "err.notHandover",
  "a deleted hand-over cannot be returned": "err.handoverDeleted",
  "amount is below what was already returned": "err.amountBelowReturned",
  "a hand-over cannot be changed into an increase or an expense, or the other way round":
    "err.handoverTypeFixed",
  "insufficient cash from brokers for this hand-over": "err.insufficientBrokerCash",
  "a hand-over cannot change the pool it was taken from; delete the entry and record the right one instead":
    "err.handoverPoolFixed",
  "source must be 'Card' or 'Broker'": "err.sourceInvalid",
  "Movement not found": "err.movementNotFound",
  "Invalid movement id": "err.movementIdInvalid",
  "amount must be a non-zero number": "err.amountNonZero",
  "Type cannot be empty": "err.typeEmpty",
  "Movement already deleted": "err.movementAlreadyDeleted",
  "Movement is not deleted": "err.movementNotDeleted",

  // Generic 500s surfaced by common worker flows.
  "Failed to fetch insurances": "err.failedLoadInsurances",
  "Failed to update insurance": "err.failedUpdateInsurance",
  "This insurance has no sale row in the broker history; repair its history before changing its price":
    "err.insuranceNoSaleRow",
  "A no-fault annulment cannot have a fee; choose the broker or the worker as the payer to charge one":
    "err.annulFeeNoFault",
  "Failed to annul insurance": "err.failedAnnullInsurance",
  "Failed to create insurance": "err.failedCreateInsurance",

  // Admin "fix forgotten shift" (as-of reset).
  "A shift has already been closed at or after this cutoff":
    "fixShiftAlreadyClosed",
  "Cutoff must be in YYYY-MM-DD HH:MM:SS format": "fixShiftInvalid",
  "Failed to close the shift as of the cutoff": "serverError",
};

// Translate a server error message to the current language. Returns an empty
// string for empty input and the original message when no translation exists.
function translateError(message) {
  if (!message) return "";
  const text = String(message).trim();
  const key = SERVER_ERROR_TRANSLATIONS[text];
  if (key) return t(key);
  // Dynamic messages that carry a value after a colon.
  if (text.startsWith("Invalid duration:")) {
    return `${t("err.invalidDuration")} ${text.slice(text.indexOf(":") + 1).trim()}`;
  }
  if (text.startsWith("Invalid vehicle type:")) {
    return `${t("err.invalidVehicleType")} ${text.slice(text.indexOf(":") + 1).trim()}`;
  }
  // A blanc that is already in another broker's batches names that broker as
  // "... (Broker Name)" at the end of the server message.
  if (
    text.startsWith(
      "This blanc number belongs to another broker's blanc batches"
    )
  ) {
    const open = text.indexOf("(");
    const close = text.lastIndexOf(")");
    const broker =
      open !== -1 && close > open ? text.slice(open + 1, close).trim() : "";
    return fmt(t("err.blancBelongsToAnotherBroker"), { broker });
  }
  // A blanc that belongs to one of the office's crossings is confirmable (the
  // server answers BLANC_BELONGS_TO_OFFICE); same "... (Name)" shape.
  if (
    text.startsWith(
      "This blanc number belongs to our office's blanc batches"
    )
  ) {
    const open = text.indexOf("(");
    const close = text.lastIndexOf(")");
    const broker =
      open !== -1 && close > open ? text.slice(open + 1, close).trim() : "";
    return fmt(t("err.blancBelongsToOffice"), { broker });
  }
  // The as-of shift reset names the currency in these messages.
  const asOfPrefixes = [
    [
      "Today's cash is below the midnight balance for ",
      "fixShiftCashBelow",
    ],
    [
      "Cash from brokers is below the midnight balance for ",
      "fixShiftBrokerBelow",
    ],
    [
      "The cash balance at the cutoff is negative for ",
      "fixShiftCutoffNegative",
    ],
  ];
  for (const [prefix, key] of asOfPrefixes) {
    if (text.startsWith(prefix)) {
      return fmt(t(key), { currency: text.slice(prefix.length).trim() });
    }
  }
  return text;
}

function roleLabel(role) {
  return t(`role.${role}`, ROLE_LABELS[role] || String(role));
}

// Translate any static DOM marked with data-i18n / data-i18n-placeholder /
// data-i18n-title attributes.
function translatePage() {
  document.documentElement.lang = currentLang;
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    node.textContent = t(node.getAttribute("data-i18n"));
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
    node.placeholder = t(node.getAttribute("data-i18n-placeholder"));
  });
  document.querySelectorAll("[data-i18n-title]").forEach((node) => {
    node.title = t(node.getAttribute("data-i18n-title"));
  });
}

// Format a date/datetime (Date object or MySQL "YYYY-MM-DD HH:MM:SS" string)
// as "dd-mm-yyyy HH:mm". Every date shown in the app uses this order; a value
// without a time keeps the same date part. Used for the current-cash
// transaction/reset timestamps, the tables and the broker history.
function formatDateTime(value) {
  if (value === undefined || value === null || value === "") return "";
  let d;
  if (value instanceof Date) {
    d = value;
  } else if (typeof value === "string") {
    const s = value.trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/);
    if (m) {
      d = new Date(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5])
      );
    } else {
      d = new Date(s);
    }
  } else {
    d = new Date(value);
  }
  if (!d || isNaN(d.getTime())) return String(value ?? "");
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}`
  );
}

// Format a calendar day (Date object or "YYYY-MM-DD" string) as "dd-mm-yyyy",
// without a time. Same date order as formatDateTime, for the places that show
// only a day (e.g. a broker's starting balance date or a day pager).
function formatDateOnly(value) {
  if (value === undefined || value === null || value === "") return "";
  let d;
  if (value instanceof Date) {
    d = value;
  } else if (typeof value === "string") {
    const s = value.trim();
    // Parse the calendar day directly so no timezone shift can move it. A
    // stored DATETIME ("2026-10-01 00:00:00") keeps its day as well.
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/);
    if (!m) return s;
    d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  } else {
    d = new Date(value);
  }
  if (!d || isNaN(d.getTime())) return String(value ?? "");
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`;
}

function getToken() {
  return localStorage.getItem("token") || "";
}
function getUsername() {
  return localStorage.getItem("username") || "";
}
function getRole() {
  return localStorage.getItem("role") || "";
}
function getBranch() {
  return localStorage.getItem("branch") || "";
}

// The Bulins portal step is switched on or off per computer from the Settings
// tab (see settingsView in WorkPage.js). Every page reads the same
// answer from localStorage, so the form follows the dashboard. Off means a
// policy is saved in the in-app form and never written into Bulins; the default
// is on, exactly as before the switch existed.
const BULINS_WEB_FORM_KEY = "bulinsWebForm";
function isBulinsWebFormEnabled() {
  try {
    return localStorage.getItem(BULINS_WEB_FORM_KEY) !== "0";
  } catch (err) {
    return true;
  }
}
function setBulinsWebFormEnabled(enabled) {
  try {
    localStorage.setItem(BULINS_WEB_FORM_KEY, enabled ? "1" : "0");
    return true;
  } catch (err) {
    return false;
  }
}

// Autonomous mode (admin only, Settings tab): the kiosk on the second monitor.
// The main process keeps the real state (userData/autonomous-settings.json);
// this localStorage copy is the quick mirror the dashboard and the kiosk page
// read to know whether a scan belongs to the kiosk (see WorkPage.js).
const AUTONOMOUS_MODE_KEY = "autonomousMode";
const AUTONOMOUS_DISPLAY_KEY = "autonomousDisplay";
function isAutonomousModeEnabled() {
  try {
    // Only an admin account runs the kiosk: a worker's session on the same
    // computer never hands a scan to it (main enforces the same rule).
    return (
      getRole() === "1" &&
      localStorage.getItem(AUTONOMOUS_MODE_KEY) === "1"
    );
  } catch (err) {
    return false;
  }
}
function setAutonomousModeEnabled(enabled) {
  try {
    localStorage.setItem(AUTONOMOUS_MODE_KEY, enabled ? "1" : "0");
    return true;
  } catch (err) {
    return false;
  }
}
function getAutonomousDisplayId() {
  try {
    return localStorage.getItem(AUTONOMOUS_DISPLAY_KEY) || "";
  } catch (err) {
    return "";
  }
}
function setAutonomousDisplayId(displayId) {
  try {
    localStorage.setItem(AUTONOMOUS_DISPLAY_KEY, String(displayId || ""));
    return true;
  } catch (err) {
    return false;
  }
}

// Skip printing (admin only, Settings tab): a per-computer switch that makes
// the app skip the printing steps it normally does by itself - the certificate
// print before Bulins opens, the kiosk's silent scan print and the automatic
// printing of the downloaded policy PDFs. The main process keeps the real state
// (userData/admin-settings.json); this localStorage copy is the mirror the form
// page reads synchronously when the certificate step runs, and the kiosk page
// reads for its Done screen. Only an admin can turn it on, but it applies to
// every flow on this computer.
const SKIP_PRINTING_KEY = "skipPrinting";
function isSkipPrintingEnabled() {
  try {
    return localStorage.getItem(SKIP_PRINTING_KEY) === "1";
  } catch (err) {
    return false;
  }
}
function setSkipPrintingEnabled(enabled) {
  try {
    if (enabled) localStorage.setItem(SKIP_PRINTING_KEY, "1");
    else localStorage.removeItem(SKIP_PRINTING_KEY);
    return true;
  } catch (err) {
    return false;
  }
}

// The blancs (pre-numbered blank policy forms) loaded in the kiosk's printer
// (Settings tab, admins only): the starting and ending number typed for the
// stack and the next one to use. The main process keeps the real state
// (userData/blanc-stack.json); this localStorage copy is the mirror the
// add-insurance form reads synchronously, so the next blanc lands in the
// blanc-number box the moment the kiosk's form loads (see nextBlancNumber below
// and renderer/AddInsurance/AddInsurance.js, prefillBlancFromStack). The same
// shape as the main process keeps: { start, end, next }, 0 when nothing is
// loaded.
const BLANC_STACK_KEY = "blancStack";
function getBlancStack() {
  try {
    const raw = JSON.parse(localStorage.getItem(BLANC_STACK_KEY) || "null");
    if (!raw || typeof raw !== "object") return { start: 0, end: 0, next: 0 };
    return {
      start: Number(raw.start) || 0,
      end: Number(raw.end) || 0,
      next: Number(raw.next) || 0,
    };
  } catch (err) {
    return { start: 0, end: 0, next: 0 };
  }
}
function setBlancStack(stack) {
  try {
    const start = Number(stack && stack.start) || 0;
    const end = Number(stack && stack.end) || 0;
    const next = Number(stack && stack.next) || 0;
    if (!start || !end || end < start) localStorage.removeItem(BLANC_STACK_KEY);
    else localStorage.setItem(BLANC_STACK_KEY, JSON.stringify({ start, end, next }));
    return true;
  } catch (err) {
    return false;
  }
}
// The blanc the form should offer: the lowest one still in the stack, 0 when no
// blancs are loaded or the stack is used up (next sits past the last number).
function nextBlancNumber() {
  const stack = getBlancStack();
  if (!stack.start || !stack.end || !stack.next) return 0;
  if (stack.next < stack.start || stack.next > stack.end) return 0;
  return stack.next;
}

function getPricingCache() {
  try {
    const cached = localStorage.getItem("brokerPricing");
    return cached ? JSON.parse(cached) : null;
  } catch {
    return null;
  }
}

function setPricingCache(pricing) {
  if (pricing) {
    localStorage.setItem("brokerPricing", JSON.stringify(pricing));
  }
}

/**
 * Fetch broker pricing from server and cache it locally.
 * Call this on login to update the pricing cache.
 *
 * @returns {Promise<object|null>} Pricing object {Auto: {15: price, ...}, ...}
 */
async function fetchBrokerPricing() {
  try {
    const branch = getBranch();
    const query = branch ? `?branch=${encodeURIComponent(branch)}` : "";
    const data = await api(`/tariffs/my-pricing${query}`);
    if (data && data.pricing) {
      setPricingCache(data.pricing);
      return data.pricing;
    }
  } catch (err) {
    if (err && err.status === 404) {
      // This user has no broker/pricing assigned on the server. Drop any stale
      // cache so old prices are never applied.
      localStorage.removeItem("brokerPricing");
      return null;
    }
    console.warn("Failed to fetch broker pricing:", err);
  }
  return null;
}

/**
 * Get a specific insurance price for the given type and duration.
 *
 * @param {string} insuranceType - e.g., "Auto", "Motor", "Bus", "Trailer"
 * @param {number} duration - days: 15, 30, 90
 * @returns {number|null} Price or null if not found
 */
function getInsurancePrice(insuranceType, duration) {
  const pricing = getPricingCache();
  if (
    !pricing ||
    !pricing[insuranceType] ||
    pricing[insuranceType][duration] === undefined
  ) {
    return null;
  }
  return pricing[insuranceType][duration];
}

function clearSession() {
  localStorage.removeItem("token");
  localStorage.removeItem("username");
  localStorage.removeItem("role");
}

// Drop the session and go back to the login page.
//
// `noticeKey` is an i18n key explaining WHY the worker was sent back (expired
// token, token replaced by a newer login). It is stored as a one-shot notice the
// login page shows once, so a forced logout never looks like "the program just
// refuses to let me in".
function redirectToLogin(noticeKey) {
  clearSession();
  try {
    if (noticeKey) localStorage.setItem("loginNotice", noticeKey);
    else localStorage.removeItem("loginNotice");
  } catch {
    // localStorage unavailable: the redirect still has to happen.
  }
  window.bridge.LoadNewPage("renderer/LoginPage/index.html");
}

// Send a client-side event to the main process, which appends it to
// userData/logs/network.log. The DevTools console (Ctrl + ~) is the only trail a
// connection problem leaves today, and a worker in the field cannot read it, so
// the interesting events are mirrored into a file support can collect.
function logEvent(channel, message) {
  try {
    if (window.bridge && typeof window.bridge.LogEvent === "function") {
      window.bridge.LogEvent(channel, message);
    }
  } catch {
    // Logging must never break the page.
  }
}

// How long a single REST request may run before it is aborted. Slow or unstable
// connections would otherwise leave the UI stuck on a request that will never
// finish. GETs are safe to retry, so they also get a couple of automatic
// attempts; mutating requests (POST/PATCH/PUT/DELETE) are never retried because
// a retry could apply the change twice.
const API_TIMEOUT_MS = 45000;
const API_MAX_ATTEMPTS = 3;
const API_RETRY_BASE_MS = 800;

function apiIsRetryable(method) {
  const m = String(method || "GET").toUpperCase();
  return m === "GET" || m === "HEAD";
}

// Fetch helper that attaches the Bearer token and handles 401 globally.
async function api(path, options = {}) {
  const headers = Object.assign(
    { Authorization: `Bearer ${getToken()}` },
    options.headers || {}
  );
  const method = String(options.method || "GET").toUpperCase();
  const retryable = apiIsRetryable(method);
  const attempts = retryable ? API_MAX_ATTEMPTS : 1;

  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      await new Promise((r) =>
        setTimeout(r, API_RETRY_BASE_MS * Math.pow(2, attempt - 1))
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        ...options,
        headers,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      // Timeout (AbortError) or a network-level failure (fetch rejects with a
      // TypeError when the connection cannot be made). Retry idempotent
      // requests so a momentary blip does not fail the whole operation.
      if (
        retryable &&
        (err.name === "AbortError" || err instanceof TypeError)
      ) {
        lastError = err;
        continue;
      }
      throw err;
    }

    // Read the body as text first so a non-JSON reply (e.g. an HTML error page
    // from the hosting CDN/firewall or a proxy) can still be diagnosed. Every
    // error our own server sends is JSON with an `error` field.
    let raw = "";
    try {
      raw = await res.text();
    } catch {
      raw = "";
    }
    let data = {};
    let isJson = false;
    if (raw) {
      try {
        data = JSON.parse(raw);
        isJson = true;
      } catch {
        data = {};
      }
    }
    clearTimeout(timer);

    if (res.status === 401) {
      redirectToLogin("sessionExpired");
      throw new Error(
        data.error ? translateError(data.error) : t("sessionExpired")
      );
    }
    if (!res.ok) {
      // A transient server-side state (rate limit / 5xx): retry idempotent
      // requests so a momentary server blip does not fail the whole operation.
      if (retryable && (res.status === 429 || res.status >= 500)) {
        lastError = new Error(
          data.error ? translateError(data.error) : `Request failed (${res.status})`
        );
        lastError.status = res.status;
        continue;
      }
      let message = data.error ? translateError(data.error) : "";
      if (!message) {
        // Not produced by the InsuranceServer API: the request was rejected
        // before it reached the application (hosting CDN / web application
        // firewall, antivirus or network proxy).
        const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
        const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : "";
        message = isJson
          ? `Request failed (${res.status})`
          : `${t("blockedBeforeServer")} (HTTP ${res.status}${
              title ? ` - ${title}` : ""
            })`;
        console.error(
          `API ${method} ${path} was rejected outside the ` +
            `application: HTTP ${res.status}, server=${
              res.headers.get("server") || "?"
            }, request-id=${res.headers.get("x-hcdn-request-id") || "?"}, ` +
            `body: ${raw.slice(0, 500)}`
        );
      }
      const error = new Error(message);
      error.status = res.status;
      error.code = data.code || null;
      throw error;
    }
    return data;
  }

  // All retries were exhausted on a retryable request: surface the last error.
  if (lastError) throw lastError;
  throw new Error("Request failed");
}

// ---------------------------------------------------------------------------
// Used insurance numbers (asked before a policy is saved)
//
// A blank number is the policy's key on the server, so a second save with the
// same one is refused when it arrives. A policy number is not unique in the
// database, so a mistyped one can store the same sale twice without anything
// complaining. Both are checked BEFORE anything is queued or sent, and the save
// stops with a message on the field that is taken.
//
// The check is deliberately forgiving:
//   * `GET /insurances` matches a number PARTIALLY (a fragment finds the row),
//     so only an exact match on the column asked about counts as "in use";
//   * a failed or slow answer counts as "free". The policy then goes through
//     the durable outbox, which is exactly what must keep working while the
//     server is unreachable - the server's own unique key stays the judge.
// ---------------------------------------------------------------------------

// How long a form waits for an answer before it saves anyway. The check is a
// guard, not a gate: a hanging server must not hold Save for the minutes the
// retrying GET helper can spend.
const INSURANCE_NUMBER_CHECK_MS = 4000;

// Characters that look like nothing but are a real part of the string - and on
// the server a real part of the PRIMARY KEY: `'149990'` and `'149990 '` are two
// different keys under its NO PAD collation, and a zero-width space is one
// under ANY collation. The same list lives in the server's
// Requests/InsuranceKinds.js (normalizePolicyNumber), which applies it to every
// number before storing it.
const INVISIBLE_POLICY_NUMBER_CHARS =
  /[\u00A0\u00AD\u180E\u2000-\u200F\u2028-\u202F\u205F-\u206F\uFEFF]/g;

// The stored form of a policy / blanc number: leading and trailing whitespace
// and invisible characters removed, nothing else. A value pasted out of an
// email or a PDF is therefore compared - and submitted - exactly as the server
// will keep it.
function normalizePolicyNumber(value) {
  return String(value ?? "")
    .replace(INVISIBLE_POLICY_NUMBER_CHARS, "")
    .trim();
}

// Do two values name the same number? Trimmed text, letter case ignored, with a
// numeric fallback because MySQL may hand back 14999 for a column submitted as
// "14999". A missing value never matches.
function sameInsuranceNumber(a, b) {
  const x = normalizePolicyNumber(a);
  const y = normalizePolicyNumber(b);
  if (x === "" || y === "") return false;
  if (x === y) return true;
  if (x.toLowerCase() === y.toLowerCase()) return true;
  const nx = Number(x);
  const ny = Number(y);
  return Number.isFinite(nx) && Number.isFinite(ny) && nx === ny;
}

// The stored row an answer names, or null when the number is free. The partial
// search may return a longer / shorter number, which is why the column is
// compared again here.
function usedInsuranceRow(rows, column, wanted) {
  const wantedText = normalizePolicyNumber(wanted);
  if (!wantedText) return null;
  const list = Array.isArray(rows) ? rows : [];
  return (
    list.find((row) => row && sameInsuranceNumber(row[column], wantedText)) ||
    null
  );
}

// Asks whether the blank or the policy number already belongs to a stored
// insurance. Returns { blanc, policy }: the blocking row for each number, or
// null when that number is free. The lookups run in parallel; one that fails
// (or takes longer than `timeoutMs`) leaves its number "free".
async function findUsedInsuranceNumbers({
  blancNumber,
  policyNumber,
  timeoutMs = INSURANCE_NUMBER_CHECK_MS,
} = {}) {
  const answer = { blanc: null, policy: null };
  const lookups = [];

  const check = (number, param, column, key) => {
    const wanted = normalizePolicyNumber(number);
    if (!wanted) return;
    lookups.push(
      api(`/insurances?${param}=${encodeURIComponent(wanted)}`)
        .then((data) => {
          answer[key] = usedInsuranceRow(
            data && data.insurances,
            column,
            wanted
          );
        })
        .catch((err) => {
          console.warn("Insurance number check failed:", err);
        })
    );
  };

  check(blancNumber, "blancNumber", "BlancNumber", "blanc");
  check(policyNumber, "policyNumber", "PolicyNumber", "policy");
  if (!lookups.length) return answer;

  let timer = null;
  const budget = new Promise((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([Promise.all(lookups), budget]);
  clearTimeout(timer);
  return answer;
}

// DOM factory.
function el(tag, text, attrs) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (attrs) {
    for (const key in attrs) {
      if (key === "class") node.className = attrs[key];
      else if (key === "type") node.type = attrs[key];
      else node.setAttribute(key, attrs[key]);
    }
  }
  return node;
}

// ---------------------------------------------------------------------------
// Password visibility toggle
//
// One eye icon, one behaviour, everywhere a password is typed. The icon is a
// single outline eye drawn with `currentColor` (so it follows the theme) plus a
// slash that is stroked in when the password becomes readable: a plain eye means
// "masked", an eye with a slash means "readable right now". Geometry, in a
// 0 0 24 24 box:
//   * the lens: two quadratic curves meeting in sharp corners at (2.5 12) and
//     (21.5 12);
//   * the pupil: circle at (12 12) r=2.8;
//   * the slash: 45 degrees through the middle, longer than the lens is wide
//     (~23.2 units) -- app.css animates it with a 24 unit dash.
// The pressed state lives on aria-pressed, which is what the CSS keys off, so
// the icon and the screen-reader state can never disagree.
// ---------------------------------------------------------------------------
const PASSWORD_EYE_ICON_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
  '<path d="M2.5 12Q6.25 5.6 12 5.6T21.5 12Q17.75 18.4 12 18.4T2.5 12Z"/>' +
  '<circle cx="12" cy="12" r="2.8"/>' +
  '<path class="pw-eye-slash" d="M3.8 3.8 20.2 20.2"/>' +
  "</svg>";

// Wires an eye button to a password input. Returns a handle whose sync() is
// called again after a language switch, because the label is translated.
function setupPasswordToggle(button, input) {
  if (!button || !input) return null;

  function sync() {
    const visible = input.type === "text";
    const label = t(visible ? "hidePassword" : "showPassword");
    button.setAttribute("aria-pressed", visible ? "true" : "false");
    button.setAttribute("aria-label", label);
    button.title = label;
  }

  button.addEventListener("click", () => {
    const visible = input.type === "text";
    // Flipping the type moves the caret to the end in Chromium; put it back so
    // a typo in the middle of the password can be corrected while it is shown.
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const direction = input.selectionDirection;
    input.type = visible ? "password" : "text";
    try {
      if (typeof start === "number") {
        input.setSelectionRange(start, end, direction);
      }
    } catch (err) {
      // Not offered by every input type: the caret position is cosmetic.
    }
    // The click moved focus to the button; hand it back so typing continues.
    if (typeof input.focus === "function") input.focus();
    sync();
  });

  // Start from the field's real state: a page may render it already readable.
  sync();
  return { sync };
}

// Toast notification. `pointer-events` is disabled via CSS so a visible toast
// can never block pointer events on the inputs underneath it (this was a
// source of "sometimes unresponsive" input fields).
// Confirmation / error toasts stay on screen for 6.5 s (previously 3.5 s) so
// the worker has time to notice and read them.
const TOAST_DURATION_MS = 6500;
let toastTimer = null;
function toast(text, type = "info") {
  if (!text) return;
  const existing = document.querySelector(".toast");
  if (existing) existing.remove();

  const node = el("div", text, { class: `toast ${type}` });
  // Errors interrupt screen readers; confirmations are announced politely.
  node.setAttribute("role", type === "error" ? "alert" : "status");
  node.setAttribute("aria-live", type === "error" ? "assertive" : "polite");
  document.body.appendChild(node);

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), TOAST_DURATION_MS);
}

// ---------------------------------------------------------------------------
// Attachment windows and their right-click menu
// ---------------------------------------------------------------------------
// Every page can show attachments (email files, request documents, dropped
// files). A right-click asks the main process for a small native menu; the
// page then performs the choice, so a print that fails still reaches the
// worker through the usual toast.

/** The window toolbar's and the menu's words, in the worker's language. */
function attachmentViewerLabels() {
  return {
    openWindow: t("attachments.openWindow"),
    openWindowAndPrint: t("attachments.openWindowAndPrint"),
    openExternal: t("attachments.openExternal"),
    fit: t("viewer.fit"),
    resetZoom: t("viewer.resetZoom"),
    zoomIn: t("viewer.zoomIn"),
    zoomOut: t("viewer.zoomOut"),
    rotateLeft: t("viewer.rotateLeft"),
    rotateRight: t("viewer.rotateRight"),
    print: t("viewer.print"),
  };
}

/** True for the files an in-app window can show: pictures and PDFs. */
function attachmentPreviewable(file) {
  const mime = String((file && file.mimeType) || "").toLowerCase();
  if (mime.startsWith("image/") || mime === "application/pdf") return true;
  return String((file && file.filename) || "").toLowerCase().endsWith(".pdf");
}

/** Print one attachment through the existing silent print path. */
async function printAttachmentFile(file) {
  if (!file || !file.base64) return;
  if (!window.bridge || typeof window.bridge.PrintAttachment !== "function") {
    return;
  }
  try {
    const result = await window.bridge.PrintAttachment({
      filename: file.filename || "attachment",
      mimeType: file.mimeType || "application/octet-stream",
      base64: file.base64,
    });
    if (result && result.ok) {
      toast(t("add.printSuccess"), "success");
    } else if (result && result.cancelled) {
      toast(t("email.printCancelled"), "info");
    } else {
      const reason = (result && result.error) || "unknown error";
      console.error("PrintAttachment failed:", reason);
      toast(`${t("add.printFailed")} - ${t("add.printFailedHint")}`, "error");
    }
  } catch (err) {
    console.error("PrintAttachment failed:", err);
    toast(`${t("add.printFailed")} - ${t("add.printFailedHint")}`, "error");
  }
}

/**
 * The right-click handler body for an attachment. `file` is
 * `{ filename, mimeType, base64 }`. A picture or PDF opens in its own window;
 * a file the window cannot show only gets "Open with the default app".
 */
async function attachmentContextMenu(file) {
  if (!file || typeof file.base64 !== "string" || !file.base64) return;
  const payload = {
    filename: file.filename || "attachment",
    mimeType: file.mimeType || "application/octet-stream",
    base64: file.base64,
    canPreview: attachmentPreviewable(file),
    labels: attachmentViewerLabels(),
  };

  if (!window.bridge || typeof window.bridge.ShowAttachmentMenu !== "function") {
    // A plain browser (or a test context): keep the old download behaviour.
    const link = document.createElement("a");
    link.href = `data:${payload.mimeType};base64,${payload.base64}`;
    link.download = payload.filename;
    link.click();
    return;
  }

  let choice = null;
  try {
    choice = await window.bridge.ShowAttachmentMenu(payload);
  } catch (err) {
    console.error("Could not show the attachment menu:", err);
    toast(t("attachments.windowFailed"), "error");
    return;
  }
  if (!choice || !choice.ok) {
    if (choice && choice.error) {
      console.warn("The attachment menu was not shown:", choice.error);
    }
    return;
  }

  if (choice.action === "openExternal") {
    if (typeof window.bridge.OpenAttachmentExternal === "function") {
      window.bridge.OpenAttachmentExternal(payload);
    }
    return;
  }
  if (choice.action !== "openWindow" && choice.action !== "openWindowAndPrint") {
    return;
  }

  try {
    const opened = await window.bridge.OpenAttachmentWindow(payload);
    if (!opened || !opened.ok) {
      if (opened && opened.error) {
        console.error("Could not open the attachment window:", opened.error);
      }
      toast(t("attachments.windowFailed"), "error");
      return;
    }
  } catch (err) {
    console.error("Could not open the attachment window:", err);
    toast(t("attachments.windowFailed"), "error");
    return;
  }

  if (choice.action === "openWindowAndPrint") {
    await printAttachmentFile(payload);
  }
}

// ---------------------------------------------------------------------------
// Themed confirmation dialog - replaces the native window.confirm()
//
// The native dialog is drawn by the OS: a bright window that ignores the app's
// dark theme, with a system font and system buttons. appConfirm() asks the same
// question in the app's own dialog - a card over a dimmed backdrop, styled like
// the modals and toasts - and resolves true/false exactly like confirm():
//
//   if (
//     !(await appConfirm(t("deleteInsuranceConfirm"), {
//       danger: true,
//       confirmLabel: t("delete"),
//     }))
//   ) {
//     return;
//   }
//
// Options: `danger` paints the icon and the confirm button in the danger colour
// (for actions that delete or discard data), `title`, `confirmLabel` and
// `cancelLabel` override the default texts.
//
// Escape and a click on the backdrop cancel. The two buttons are ordinary
// <button>s, so Enter/Space activate whichever has focus; Cancel is focused
// first so a stray Enter cannot destroy anything.
// ---------------------------------------------------------------------------
let confirmDialogNode = null;
let confirmDialogResolve = null;
let confirmDialogKeydown = null;
let confirmDialogPreviousFocus = null;
let confirmDialogDismiss = null;

function closeConfirmDialog(result) {
  if (!confirmDialogResolve) return;
  const resolve = confirmDialogResolve;
  const node = confirmDialogNode;
  const keydown = confirmDialogKeydown;
  const previousFocus = confirmDialogPreviousFocus;
  confirmDialogNode = null;
  confirmDialogResolve = null;
  confirmDialogKeydown = null;
  confirmDialogPreviousFocus = null;
  confirmDialogDismiss = null;
  document.removeEventListener("keydown", keydown, true);
  if (node) node.remove();
  // Hand focus back to whatever the worker was using before the question.
  if (previousFocus && typeof previousFocus.focus === "function") {
    try {
      previousFocus.focus();
    } catch (err) {
      // The control may have been re-rendered away in the meantime.
    }
  }
  resolve(result);
}

function appConfirm(message, options) {
  const opts = options || {};
  // An acknowledgement (appAlert) asks nothing: one OK button, and Escape or a
  // backdrop click accept it - there is no "no" to give.
  const acknowledge = opts.acknowledge === true;
  // One question at a time: a newer one replaces the open one, and the older
  // promise resolves false so the action it guarded never runs.
  if (confirmDialogResolve) closeConfirmDialog(false);
  // Without a DOM (unit tests, a plain-browser preview) there is nothing to
  // click, so the answer is "no" - never run a destructive action by default.
  // A notice has nothing to refuse, so it is accepted instead.
  if (typeof document === "undefined" || !document.body) {
    return Promise.resolve(acknowledge);
  }

  return new Promise((resolve) => {
    const backdrop = el("div", null, { class: "confirm-backdrop" });
    const dialog = el("div", null, {
      class: "confirm-dialog",
      role: "alertdialog",
      "aria-modal": "true",
      "aria-labelledby": "ConfirmDialogTitle",
      "aria-describedby": "ConfirmDialogMessage",
    });

    // `danger` paints a destructive question; `tone: "success" / "info"`
    // paints the notice that confirms a completed action. `tone: "error"` is
    // the danger colour with the warning glyph.
    const danger = opts.danger === true || opts.tone === "error";
    const tone = danger
      ? "danger"
      : opts.tone === "success"
        ? "success"
        : opts.tone === "info"
          ? "info"
          : "";
    const icon =
      opts.icon ||
      (danger ? "⚠" : tone === "success" ? "✓" : tone === "info" ? "i" : "?");

    const header = el("div", null, { class: "confirm-header" });
    header.appendChild(
      el("span", icon, {
        class: tone ? `confirm-icon ${tone}` : "confirm-icon",
        "aria-hidden": "true",
      })
    );
    header.appendChild(
      el("h2", opts.title || t("confirmTitle"), {
        class: "confirm-title",
        id: "ConfirmDialogTitle",
      })
    );
    dialog.appendChild(header);
    dialog.appendChild(
      el("p", message, {
        class: "confirm-message",
        id: "ConfirmDialogMessage",
      })
    );

    const actions = el("div", null, { class: "confirm-actions" });
    const cancelButton = acknowledge
      ? null
      : el("button", opts.cancelLabel || t("confirmCancel"), {
          class: "secondary",
          type: "button",
        });
    const confirmButton = el(
      "button",
      opts.confirmLabel || t(acknowledge ? "alertOk" : "confirmOk"),
      {
        class: danger ? "danger" : "",
        type: "button",
      }
    );
    if (cancelButton) {
      cancelButton.addEventListener("click", () => closeConfirmDialog(false));
      actions.appendChild(cancelButton);
    }
    confirmButton.addEventListener("click", () => closeConfirmDialog(true));
    actions.appendChild(confirmButton);
    dialog.appendChild(actions);
    backdrop.appendChild(dialog);

    // Capture phase: an open dashboard modal closes on Escape in its own
    // document-level listener, which must not also fire behind the question.
    // Dismissing a notice accepts it; dismissing a question answers "no".
    const dismiss = () => closeConfirmDialog(acknowledge ? true : false);
    const keydown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    document.addEventListener("keydown", keydown, true);
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) dismiss();
    });

    confirmDialogNode = backdrop;
    confirmDialogResolve = resolve;
    confirmDialogKeydown = keydown;
    confirmDialogDismiss = dismiss;
    confirmDialogPreviousFocus = document.activeElement || null;
    document.body.appendChild(backdrop);
    (cancelButton || confirmButton).focus();
  });
}

// Is a confirmation dialog on screen? The dashboard's mouse back button closes
// the question first, so the click does not walk the page behind it.
function confirmDialogIsOpen() {
  return Boolean(confirmDialogResolve);
}

// Close the open confirmation dialog exactly like Escape does: a question is
// answered "no" (the action it guarded never runs), a notice is accepted.
// Returns false when nothing was open.
function closeOpenConfirmDialog() {
  if (!confirmDialogResolve || typeof confirmDialogDismiss !== "function") {
    return false;
  }
  confirmDialogDismiss();
  return true;
}

// A notice with a single OK button: the confirmation that a completed action
// really happened (a saved policy), built on the same themed dialog. It always
// resolves true once the worker acknowledges it - Escape and a backdrop click
// accept it too - so the caller can simply carry on to the next page. Built for
// the end of the insurance flow (renderer/AddInsurance), which navigates back
// to the dashboard once the policy is on the server.
function appAlert(message, options) {
  const opts = options || {};
  return appConfirm(message, {
    title: opts.title,
    confirmLabel: opts.confirmLabel || t("alertOk"),
    icon: opts.icon,
    tone: opts.tone || "info",
    acknowledge: true,
  });
}

// Log an error to the console and show it to the user in an error toast.
// `context` describes what failed (console only); the toast shows the error's
// own message, or the translated `fallbackKey` when the error has none.
function reportError(context, err, fallbackKey = "serverError") {
  console.error(`${context}:`, err);
  const message = err && err.message ? translateError(err.message) : "";
  const base = t(fallbackKey);
  toast(message && message !== base ? `${base}: ${message}` : base, "error");
}

// Handle the server's "email_send_failed" push: the reply to a broker's email
// could not be sent immediately. Tell the worker whether it was queued for
// automatic retry (so they know it is not lost) or failed for good.
function handleEmailSendFailed(msg) {
  const data = (msg && msg.data) || {};
  const email = String(data.recipient || "").trim();
  const queued = data.status === "queued";
  const text = queued
    ? email
      ? fmt(t("emailReplyQueuedTo"), { email })
      : t("emailReplyQueued")
    : email
      ? fmt(t("emailReplyFailedTo"), { email })
      : t("emailReplyFailed");
  toast(text, queued ? "info" : "error");
}

// ---------------------------------------------------------------------------
// Reply emails that never reached the broker
//
// When one of these exists, the POLICY IS ALREADY SAVED - only the return email
// with its files is missing. The server retries that email on a backoff cycle
// (1 min .. 1 h) inside a fixed attempt budget (about five hours; it stops
// earlier on a permanent error) and only after that - or when a human cancels
// it here - does it stay stopped, with the Retry button giving it a fresh
// budget. The list below is how the office sees it: a banner on every
// page, an entry in the queue panel with an X, and a "Files not sent" pill next
// to the policy it belongs to.
// ---------------------------------------------------------------------------
let replyEmails = [];
let replyEmailsLoaded = false;
const replyEmailsStoppedNotified = new Set();
const replyEmailsListeners = new Set();

// Every job that belongs to one policy (normally zero or one).
function replyEmailsForBlanc(blancNumber) {
  const wanted = String(blancNumber ?? "").trim();
  if (!wanted) return [];
  return replyEmails.filter(
    (job) => String(job.blancNumber || "").trim() === wanted
  );
}

// Jobs still waiting for their next attempt (not stopped for good).
function pendingReplyEmails() {
  return replyEmails.filter((job) => job.status === "pending");
}

function replyEmailsUnsentCount() {
  return replyEmails.length;
}

function setReplyEmails(list) {
  replyEmails = (Array.isArray(list) ? list : []).filter(
    (job) => job && (job.status === "pending" || job.status === "failed")
  );
  replyEmailsLoaded = true;
  renderReplyEmailBanner();
  refreshReplyEmailPills();
  renderOutboxBadge();
  for (const listener of replyEmailsListeners) {
    try {
      listener(replyEmails);
    } catch (err) {
      console.error("Reply email listener failed:", err);
    }
  }
}

async function loadReplyEmails() {
  // The login page loads this file too: without a session there is nothing to
  // ask for (and an API call would bounce the user with "session expired").
  if (!getToken()) {
    setReplyEmails([]);
    return replyEmails;
  }
  try {
    const data = await api("/email-replies");
    setReplyEmails(data && data.replies);
    return replyEmails;
  } catch (err) {
    // A server that does not know the endpoint (older build) simply has none.
    if (err && err.status === 404) {
      setReplyEmails([]);
      return replyEmails;
    }
    console.error("Failed to load the queued reply emails:", err);
    return replyEmails;
  }
}

// The server pushes every change (queued, attempt failed, sent, stopped,
// cancelled) so the banner, the panel and the pills stay current.
function handleEmailReplyState(msg) {
  const data = (msg && msg.data) || {};
  const id = Number(data.id);
  if (!Number.isInteger(id) || id <= 0) return;
  const previous = replyEmails.find((job) => Number(job.id) === id) || null;
  const next = {
    id,
    messageId: data.messageId || "",
    recipient: data.recipient || "",
    subject: data.subject || "",
    blancNumber: data.blancNumber || "",
    author: data.author || "",
    status: String(data.status || "pending"),
    attempts: Number(data.attempts) || 0,
    nextAttemptAt: data.nextAttemptAt || null,
    lastError: data.error || ((previous && previous.lastError) || ""),
    createdAt: (previous && previous.createdAt) || null,
  };
  const rest = replyEmails.filter((job) => Number(job.id) !== id);
  if (next.status === "pending" || next.status === "failed") rest.push(next);
  // Announce a reply that stopped for good once per job.
  if (next.status === "failed" && !replyEmailsStoppedNotified.has(id)) {
    replyEmailsStoppedNotified.add(id);
    toast(
      fmt(t("replyEmails.stoppedToast"), {
        b: next.blancNumber || next.recipient || "",
        e: next.lastError || "",
      }),
      "error"
    );
  }
  setReplyEmails(rest);
}

async function cancelReplyEmail(job) {
  if (!job || !job.id) return false;
  const email = String(job.recipient || "").trim();
  const insurance = String(job.blancNumber || "").trim();
  const confirmed = await appConfirm(
    fmt(t("replyEmails.cancelConfirm"), {
      b: insurance || "—",
      email: email || "—",
    }),
    { danger: true, confirmLabel: t("replyEmails.cancel") }
  );
  if (!confirmed) return false;
  try {
    await api(`/email-replies/${job.id}/cancel`, { method: "POST" });
    toast(t("replyEmails.cancelled"), "info");
    await loadReplyEmails();
    return true;
  } catch (err) {
    reportError("Failed to cancel the reply email retries", err);
    return false;
  }
}

async function retryReplyEmail(job) {
  if (!job || !job.id) return;
  try {
    await api(`/email-replies/${job.id}/retry`, { method: "POST" });
    await loadReplyEmails();
  } catch (err) {
    reportError("Failed to retry the reply email", err);
  }
}

// A "Files not sent" pill for a policy row: the insurance exists, the email
// with its documents does not. Returns null when the policy is fine.
function replyEmailPill(blancNumber) {
  const jobs = replyEmailsForBlanc(blancNumber);
  if (jobs.length === 0) return null;
  const stopped = jobs.every((job) => job.status === "failed");
  const hint = stopped
    ? t("replyEmails.pillStoppedHint")
    : t("replyEmails.pillHint");
  return el("span", t("replyEmails.pill"), {
    class: `reply-email-pill ${stopped ? "stopped" : "pending"}`,
    "data-reply-blanc": String(blancNumber ?? "").trim(),
    title: hint,
    style:
      "display:inline-block;margin-left:6px;padding:1px 6px;border-radius:8px;" +
      "font-size:11px;font-weight:600;white-space:nowrap;" +
      (stopped
        ? "background:#fde2e1;color:#8b1a12;border:1px solid #e8a29c;"
        : "background:#fff3cd;color:#7a5b00;border:1px solid #e4c465;"),
  });
}

// Pills already on screen follow a change without rebuilding the whole page:
// the tables re-render themselves, this only touches the markers.
function refreshReplyEmailPills() {
  if (typeof document === "undefined" || !document.querySelectorAll) return;
  for (const node of document.querySelectorAll("[data-reply-blanc]")) {
    const blanc = node.getAttribute("data-reply-blanc");
    if (replyEmailsForBlanc(blanc).length === 0) {
      node.remove();
      continue;
    }
    const fresh = replyEmailPill(blanc);
    if (fresh) node.replaceWith(fresh);
  }
}

// Add the pill to a policy row/line when its files are missing.
function appendReplyEmailPill(host, blancNumber) {
  if (!host) return null;
  // Never twice on the same host (rows are re-rendered).
  const existing = host.querySelector
    ? host.querySelector(".reply-email-pill")
    : null;
  if (existing) existing.remove();
  const pill = replyEmailPill(blancNumber);
  if (!pill) return null;
  host.appendChild(pill);
  return pill;
}

function replyEmailNextAttemptText(job) {
  if (job.status === "failed") return t("replyEmails.stopped");
  const when = job.nextAttemptAt ? new Date(job.nextAttemptAt).getTime() : 0;
  if (!when) return "";
  const minutes = Math.max(0, Math.round((when - Date.now()) / 60000));
  if (minutes <= 0) return t("replyEmails.soon");
  return fmt(t("replyEmails.nextAttempt"), { m: minutes });
}

// Follow changes on a page that prints policy rows.
function onReplyEmails(listener) {
  replyEmailsListeners.add(listener);
  if (replyEmailsLoaded) listener(replyEmails);
  return () => replyEmailsListeners.delete(listener);
}

// Guard pages that require login.
function requireLogin() {
  if (!getToken()) {
    redirectToLogin();
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Outbox (offline queue) - renderer side.
//
// The queue itself lives in the main process (see /outbox.js): it stores each
// request with its files on disk and retries every 5 s until the server
// answers, across page changes and app restarts. This part shows a floating
// "N queued" badge on every page and keeps the email workflow in sync.
// ---------------------------------------------------------------------------
let outboxState = null;
const outboxListeners = new Set();
let outboxBadge = null;
let outboxPanel = null;
let outboxTick = null;

function outboxAvailable() {
  return !!(window.bridge && typeof window.bridge.OutboxSubmit === "function");
}

function fmt(text, vars) {
  return String(text).replace(/\{(\w+)\}/g, (m, k) =>
    vars && vars[k] !== undefined ? String(vars[k]) : m
  );
}

// ---------------------------------------------------------------------------
// End-of-shift reminder (5 minutes before local midnight)
//
// Current cash is not reset automatically: a WORKER must press "End shift" so
// the branch's drawer, card balance and cash from brokers are zeroed and the
// day's report closes. A worker who forgets leaves last night's money sitting
// in today's balances. Admins do not have shifts (and no End shift button), so
// the reminder is not shown to them.
//
// `shiftReminder.js` provides the pure timing helpers; the banner itself lives
// here so every page gets it from one place.
// ---------------------------------------------------------------------------
const SHIFT_REMINDER_DISMISSED_KEY = "shiftReminderDismissedDay";
const SHIFT_REMINDER_PENDING_VIEW_KEY = "shiftReminderOpenCurrentCash";

let shiftReminderTimer = null;
let shiftReminderTick = null;
let shiftReminderNode = null;

function shiftReminderEligible() {
  // Workers only: an admin has no shift to finish. A stale role left on the
  // login page (after a crash, say) must not show a shift reminder over the
  // sign-in form either.
  if (getRole() !== "2") return false;
  return typeof getToken === "function" ? Boolean(getToken()) : true;
}

function shiftReminderTodayKey(now = new Date()) {
  if (typeof shiftReminderDayKey === "function") return shiftReminderDayKey(now);
  const p = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

function hideShiftReminder(markDismissed) {
  if (shiftReminderTick) {
    clearInterval(shiftReminderTick);
    shiftReminderTick = null;
  }
  if (shiftReminderNode) {
    shiftReminderNode.remove();
    shiftReminderNode = null;
  }
  if (markDismissed) {
    try {
      localStorage.setItem(
        SHIFT_REMINDER_DISMISSED_KEY,
        shiftReminderTodayKey(new Date())
      );
    } catch (err) {
      console.warn("Could not remember the dismissed shift reminder:", err);
    }
  }
}

// Update the countdown line every second; after midnight it switches to the
// "finish last night's shift" wording instead of counting down again.
function updateShiftReminderCountdown() {
  if (!shiftReminderNode) return;
  const countdown = shiftReminderNode.querySelector(
    ".shift-reminder-countdown"
  );
  if (!countdown) return;
  const seconds =
    typeof shiftReminderSecondsLeft === "function"
      ? shiftReminderSecondsLeft(new Date())
      : 0;
  if (seconds > 0) {
    countdown.textContent = fmt(t("shiftReminder.remaining"), {
      time: formatShiftCountdown(seconds),
    });
    countdown.classList.remove("overdue");
  } else {
    countdown.textContent = t("shiftReminder.overdue");
    countdown.classList.add("overdue");
  }
}

// Open Current cash so the worker can press "End shift". On the dashboard the
// page installs `window.__openCurrentCash`; on the insurance form the request
// is handed to the dashboard through localStorage and a page load, because the
// form has no Current cash view of its own.
async function openCurrentCashForShiftReminder() {
  if (typeof window.__openCurrentCash === "function") {
    hideShiftReminder(true);
    try {
      window.__openCurrentCash();
    } catch (err) {
      console.error("Failed to open Current cash from the shift reminder:", err);
    }
    return;
  }
  // On the insurance form this leaves the page, so make the loss of unsaved
  // form data explicit before navigating away.
  const confirmed = await appConfirm(t("shiftReminder.leaveFormConfirm"), {
    confirmLabel: t("shiftReminder.endShift"),
  });
  if (!confirmed) return;
  hideShiftReminder(true);
  try {
    localStorage.setItem(SHIFT_REMINDER_PENDING_VIEW_KEY, "1");
  } catch (err) {
    console.warn("Could not queue the Current cash view:", err);
  }
  if (window.bridge && typeof window.bridge.LoadNewPage === "function") {
    window.bridge.LoadNewPage("renderer/WorkPage/WorkPage.html");
  }
}

// True once the dashboard has been asked (from the reminder) to show Current
// cash. The flag is consumed so a later reload does not jump there again.
function consumeShiftReminderPendingView() {
  try {
    if (localStorage.getItem(SHIFT_REMINDER_PENDING_VIEW_KEY) === "1") {
      localStorage.removeItem(SHIFT_REMINDER_PENDING_VIEW_KEY);
      return true;
    }
  } catch (err) {
    console.warn("Could not read the pending Current cash view:", err);
  }
  return false;
}

function showShiftReminder() {
  if (!shiftReminderEligible() || shiftReminderNode) return;
  if (typeof document === "undefined" || !document.body) return;

  // One dismissal per day is enough; a page opened tomorrow asks again.
  try {
    const dismissed = localStorage.getItem(SHIFT_REMINDER_DISMISSED_KEY);
    if (dismissed && dismissed === shiftReminderTodayKey(new Date())) return;
  } catch (err) {
    console.warn("Could not read the dismissed shift reminder:", err);
  }

  const box = el("div", null, { class: "shift-reminder", role: "alert" });
  box.appendChild(
    el("span", "⏰", { class: "shift-reminder-icon", "aria-hidden": "true" })
  );

  const body = el("div", null, { class: "shift-reminder-body" });
  body.appendChild(
    el("strong", t("shiftReminder.title"), { class: "shift-reminder-title" })
  );
  body.appendChild(
    el("span", t("shiftReminder.body"), { class: "shift-reminder-text" })
  );
  body.appendChild(el("span", "", { class: "shift-reminder-countdown" }));
  box.appendChild(body);

  const actions = el("div", null, { class: "shift-reminder-actions" });
  const canOpenCash =
    typeof window.__openCurrentCash === "function" ||
    (window.bridge && typeof window.bridge.LoadNewPage === "function");
  if (canOpenCash) {
    const endBtn = el("button", t("shiftReminder.endShift"), {
      type: "button",
      class: "small",
    });
    endBtn.addEventListener("click", openCurrentCashForShiftReminder);
    actions.appendChild(endBtn);
  }
  const dismissBtn = el("button", t("shiftReminder.dismiss"), {
    type: "button",
    class: "secondary small",
  });
  dismissBtn.addEventListener("click", () => hideShiftReminder(true));
  actions.appendChild(dismissBtn);
  box.appendChild(actions);

  document.body.appendChild(box);
  shiftReminderNode = box;
  updateShiftReminderCountdown();
  shiftReminderTick = setInterval(updateShiftReminderCountdown, 1000);
}

// Re-render the banner after a language switch (the countdown keeps running).
function refreshShiftReminder() {
  if (!shiftReminderNode) return;
  hideShiftReminder(false);
  showShiftReminder();
}

/**
 * Arm the night's reminder. `reference` is an optional time to measure from
 * (defaults to now); `useNext` targets tomorrow's 23:55 even when called inside
 * tonight's window, which is how the timer re-arms after firing without
 * looping.
 */
function scheduleShiftReminder(reference, useNext) {
  if (shiftReminderTimer) {
    clearTimeout(shiftReminderTimer);
    shiftReminderTimer = null;
  }
  if (!shiftReminderEligible() || typeof shiftMsUntilReminder !== "function") {
    return;
  }
  // Resolve the reference time only after the guards: on a page without the
  // timing helpers (or in a test harness without a Date constructor) there is
  // nothing to schedule and no date to build.
  const now =
    reference === undefined
      ? new Date()
      : reference instanceof Date
        ? reference
        : new Date(reference);
  const delay =
    useNext && typeof shiftMsUntilNextReminder === "function"
      ? shiftMsUntilNextReminder(now)
      : Math.max(0, shiftMsUntilReminder(now));
  shiftReminderTimer = setTimeout(() => {
    shiftReminderTimer = null;
    showShiftReminder();
    // Arm the following night explicitly: at 23:55 `shiftMsUntilReminder`
    // is 0, so re-using it here would fire the banner again immediately.
    scheduleShiftReminder(undefined, true);
  }, delay);
}

function startShiftReminder() {
  if (!shiftReminderEligible()) return;
  scheduleShiftReminder();
}

// Deferred scripts run before DOMContentLoaded, so waiting for it lets the
// dashboard install window.__openCurrentCash first and the banner offer its
// "Finish shift" shortcut right away.
if (typeof document !== "undefined") {
  if (document.readyState === "loading" || document.readyState === "interactive") {
    document.addEventListener("DOMContentLoaded", startShiftReminder);
  } else {
    startShiftReminder();
  }
}

// Subscribe to queue state changes (called immediately with the last state).
function onOutboxState(listener) {
  outboxListeners.add(listener);
  if (outboxState) listener(outboxState);
  return () => outboxListeners.delete(listener);
}

// Message IDs of email policies that are queued (not yet delivered, or
// delivered but the email is not completed yet). Their cards must stay hidden.
function outboxEmailIds(state = outboxState) {
  const ids = new Set();
  for (const item of (state && state.items) || []) {
    if (item.messageId && item.status !== "failed") ids.add(item.messageId);
  }
  return ids;
}

/**
 * Send a request through the durable outbox. Waits up to `waitMs` for the
 * server, so with a normal connection it behaves like api(); when the server
 * cannot be reached the request stays queued and `{ queued: true }` returns.
 *
 * @returns {Promise<{status, queued, result?, error?, id}>}
 *   status: "sent" | "failed" | "pending" | "sending" | "auth"
 */
async function submitWithOutbox(req, waitMs = 8000) {
  if (!outboxAvailable()) {
    // Fallback (plain browser): a normal one-shot request.
    const result = await api(req.path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: req.body,
    });
    return { status: "sent", queued: false, result };
  }
  return window.bridge.OutboxSubmit(
    {
      ...req,
      baseUrl: API_BASE,
      token: getToken(),
      username: getUsername(),
    },
    waitMs
  );
}

// --- Email follow-up for queued email policies ----------------------------
// An email policy's email must stay reserved for this worker while the policy
// waits in the queue, and be completed once it is delivered. Pages that hold
// an authenticated email socket (dashboard, email form) call this after
// auth_ok and on every queue change.
const outboxClaimedEmails = new Set();
const outboxCompletingIds = new Set();

// Durable queue of email WebSocket actions (`release_email` / `complete_email`)
// that were issued right as a page was unloading while the socket was offline
// or still authenticating. Flushed on the next authenticated connection.
const PENDING_EMAIL_WS_ACTIONS_KEY = "pendingEmailWsActions";
const PENDING_EMAIL_WS_ACTIONS_TTL_MS = 24 * 60 * 60 * 1000;

function loadDurableEmailWsActions() {
  try {
    const raw = localStorage.getItem(PENDING_EMAIL_WS_ACTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed.filter(
      (a) =>
        a &&
        typeof a.type === "string" &&
        typeof a.messageId === "string" &&
        a.messageId &&
        now - (Number(a.queuedAt) || 0) < PENDING_EMAIL_WS_ACTIONS_TTL_MS
    );
  } catch {
    return [];
  }
}

function saveDurableEmailWsActions(actions) {
  try {
    if (!actions || actions.length === 0) {
      localStorage.removeItem(PENDING_EMAIL_WS_ACTIONS_KEY);
    } else {
      localStorage.setItem(PENDING_EMAIL_WS_ACTIONS_KEY, JSON.stringify(actions));
    }
  } catch {
    // ignore storage errors
  }
}

function queueDurableEmailWsAction(action) {
  if (!action || !action.type || !action.messageId) return;
  const list = loadDurableEmailWsActions().filter(
    (a) => a.messageId !== action.messageId
  );
  list.push({
    type: action.type,
    messageId: action.messageId,
    queuedAt: Date.now(),
  });
  saveDurableEmailWsActions(list);
}

function clearDurableEmailWsAction(messageId) {
  if (!messageId) return;
  const list = loadDurableEmailWsActions();
  const next = list.filter((a) => a.messageId !== messageId);
  if (next.length !== list.length) saveDurableEmailWsActions(next);
}

function flushDurableEmailWsActions(socket) {
  if (!socket || typeof socket.isReady !== "function" || !socket.isReady()) {
    return;
  }
  const list = loadDurableEmailWsActions();
  if (!list.length) return;
  const remaining = [];
  for (const action of list) {
    try {
      socket.send({ type: action.type, messageId: action.messageId });
    } catch {
      remaining.push(action);
    }
  }
  saveDurableEmailWsActions(remaining);
}

// `ownMessageId`: the email the current page itself has open (the email form).
// Its claim is managed by that page, so it is never claimed or released here -
// e.g. a policy the server rejects right away is dropped from the queue, and
// that must not hand the email the worker is still editing back to everyone.
function syncOutboxEmails(socket, ownMessageId = null) {
  if (!socket || typeof socket.isReady !== "function" || !socket.isReady()) {
    return;
  }
  const current = new Set();
  for (const item of (outboxState && outboxState.items) || []) {
    if (!item.messageId) continue;
    current.add(item.messageId);
    if (item.messageId === ownMessageId && item.status !== "sent") continue;
    try {
      if (item.status === "sent") {
        if (outboxCompletingIds.has(item.id)) continue;
        outboxCompletingIds.add(item.id);
        // Delivered: mark the email handled everywhere, then forget the item.
        socket.send({ type: "complete_email", messageId: item.messageId });
        clearDurableEmailWsAction(item.messageId);
        outboxClaimedEmails.delete(item.messageId);
        window.bridge
          .OutboxAcknowledge(item.id)
          .catch((err) => {
            outboxCompletingIds.delete(item.id);
            console.error("Failed to acknowledge outbox item:", err);
          });
      } else if (!outboxClaimedEmails.has(item.messageId)) {
        // Still queued: keep the email reserved so nobody handles it twice.
        clearDurableEmailWsAction(item.messageId);
        socket.send({
          type: "claim_email",
          messageId: item.messageId,
          restore: true,
        });
        outboxClaimedEmails.add(item.messageId);
      }
    } catch (err) {
      console.error("Failed to sync queued email policy:", err);
    }
  }
  // Discarded by the worker: give the email back to everyone.
  for (const messageId of Array.from(outboxClaimedEmails)) {
    if (current.has(messageId) || messageId === ownMessageId) continue;
    outboxClaimedEmails.delete(messageId);
    try {
      socket.send({ type: "release_email", messageId });
    } catch (err) {
      console.error("Failed to release discarded email policy:", err);
    }
  }
}

// A reconnect starts a new server-side session: claims must be re-sent.
function resetOutboxEmailClaims() {
  outboxClaimedEmails.clear();
  outboxCompletingIds.clear();
}

// --- Badge + panel ---------------------------------------------------------
function outboxStatusLabel(status) {
  return t(`outbox.status.${status}`, status);
}

function ensureOutboxBadge() {
  if (outboxBadge || !document.body) return;
  outboxBadge = el("button", "", {
    id: "OutboxBadge",
    type: "button",
    class: "outbox-badge hidden",
  });
  outboxBadge.addEventListener("click", () => toggleOutboxPanel());
  outboxPanel = el("div", null, { id: "OutboxPanel", class: "outbox-panel hidden" });
  document.body.appendChild(outboxPanel);
  document.body.appendChild(outboxBadge);
}

function toggleOutboxPanel(show) {
  if (!outboxPanel) return;
  const visible = show ?? outboxPanel.classList.contains("hidden");
  outboxPanel.classList.toggle("hidden", !visible);
  if (visible) renderOutboxPanel();
}

function renderOutboxBadge() {
  ensureOutboxBadge();
  if (!outboxBadge) return;
  const s = outboxState || { items: [], unsentCount: 0, failedCount: 0 };
  const unsent = s.unsentCount || 0;
  const failed = s.failedCount || 0;
  // Reply emails the server is still retrying count too: the badge must be
  // visible for them even when the local queue is empty.
  const replies = replyEmails.length;
  const visible = unsent > 0 || failed > 0 || replies > 0;
  outboxBadge.classList.toggle("hidden", !visible);
  if (!visible) {
    toggleOutboxPanel(false);
    return;
  }
  const parts = [];
  if (unsent) parts.push(fmt(t("outbox.badgeQueued"), { n: unsent }));
  if (failed) parts.push(fmt(t("outbox.badgeFailed"), { n: failed }));
  if (replies) parts.push(fmt(t("replyEmails.badge"), { n: replies }));
  let sub = "";
  if (unsent) {
    if (s.items.some((i) => i.status === "sending")) sub = t("outbox.sendingNow");
    else if (s.nextRetryAt) {
      const secs = Math.max(0, Math.ceil((s.nextRetryAt - Date.now()) / 1000));
      sub = fmt(t("outbox.nextRetry"), { s: secs });
    }
  }
  outboxBadge.replaceChildren(
    el("span", "⇅", { class: "outbox-badge-icon" }),
    el("span", parts.join(" · "), { class: "outbox-badge-count" }),
    el("span", sub, { class: "outbox-badge-sub" })
  );
  outboxBadge.title = t("outbox.badgeTitle");
  outboxBadge.classList.toggle("outbox-badge-failed", failed > 0);
  outboxBadge.classList.toggle("outbox-badge-offline", s.connected === false);
  if (outboxPanel && !outboxPanel.classList.contains("hidden")) {
    renderOutboxPanel();
  }
}

function renderOutboxPanel() {
  if (!outboxPanel) return;
  const s = outboxState || { items: [] };
  const items = (s.items || []).filter((i) => i.status !== "sent");

  const header = el("div", null, { class: "row outbox-panel-header" });
  header.appendChild(el("strong", t("outbox.panelTitle")));
  header.appendChild(el("div", null, { class: "spacer" }));
  const retryAll = el("button", t("outbox.retryNow"), {
    class: "small",
    type: "button",
  });
  retryAll.addEventListener("click", () => {
    window.bridge
      .OutboxRetryAll(true)
      .catch((err) => reportError("Outbox retry failed", err));
  });
  header.appendChild(retryAll);
  const close = el("button", "✕", { class: "secondary small", type: "button" });
  close.addEventListener("click", () => toggleOutboxPanel(false));
  header.appendChild(close);

  const conn = el(
    "div",
    s.connected === false ? t("outbox.offline") : s.connected ? t("outbox.online") : "",
    { class: `outbox-conn ${s.connected === false ? "offline" : "online"}` }
  );
  const hint = el(
    "div",
    fmt(t("outbox.panelHint"), { s: Math.round((s.retryIntervalMs || 5000) / 1000) }),
    { class: "muted outbox-hint" }
  );

  const list = el("ul", null, { class: "outbox-list" });
  if (!items.length && !replyEmails.length)
    list.appendChild(el("li", t("outbox.empty"), { class: "muted" }));
  for (const item of items) {
    const li = el("li", null, { class: `outbox-item status-${item.status}` });
    const top = el("div", null, { class: "row" });
    top.appendChild(el("span", item.label || item.id, { class: "outbox-label" }));
    top.appendChild(el("div", null, { class: "spacer" }));
    top.appendChild(
      el("span", outboxStatusLabel(item.status), { class: "outbox-status" })
    );
    li.appendChild(top);
    const meta = [
      formatDateTime(new Date(item.createdAt)),
      fmt(t("outbox.attempts"), { n: item.attempts || 0 }),
    ];
    li.appendChild(el("div", meta.join(" · "), { class: "muted small" }));
    if (item.lastError) {
      li.appendChild(el("div", item.lastError, { class: "outbox-error small" }));
    }
    const actions = el("div", null, { class: "row outbox-actions" });
    if (item.status === "failed") {
      const retry = el("button", t("outbox.retry"), { class: "small", type: "button" });
      retry.addEventListener("click", () =>
        window.bridge.OutboxRetry(item.id).catch((err) => reportError("Outbox retry failed", err))
      );
      actions.appendChild(retry);
    }
    if (item.status !== "sending") {
      const discard = el("button", t("outbox.discard"), {
        class: "danger small",
        type: "button",
      });
      discard.addEventListener("click", async () => {
        const confirmed = await appConfirm(t("outbox.discardConfirm"), {
          danger: true,
          confirmLabel: t("outbox.discard"),
        });
        if (!confirmed) return;
        window.bridge
          .OutboxDiscard(item.id)
          .catch((err) => reportError("Outbox discard failed", err));
      });
      actions.appendChild(discard);
    }
    if (actions.childNodes.length) li.appendChild(actions);
    list.appendChild(li);
  }
  // Reply emails the server keeps retrying: the policy is saved, its files are
  // not with the broker yet.
  appendReplyEmailPanelItems(list);
  outboxPanel.replaceChildren(header, conn, hint, list);
}

// One entry per job in the queue panel, with the X that stops the retries.
function appendReplyEmailPanelItems(list) {
  for (const job of replyEmails) {
    const stopped = job.status === "failed";
    const li = el("li", null, {
      class: `outbox-item reply-email status-${job.status}`,
    });
    const top = el("div", null, { class: "row" });
    top.appendChild(
      el("span", job.blancNumber || job.recipient || `#${job.id}`, {
        class: "outbox-label",
      })
    );
    top.appendChild(el("div", null, { class: "spacer" }));
    top.appendChild(
      el("span", stopped ? t("replyEmails.stopped") : t("replyEmails.sending"), {
        class: "outbox-status",
      })
    );
    // The X stops the retries: the mail never went out and will be sent by
    // hand. The confirmation explains what that means.
    const stop = el("button", "✕", {
      class: "danger small reply-email-cancel",
      type: "button",
      title: t("replyEmails.cancelHint"),
    });
    stop.addEventListener("click", () => cancelReplyEmail(job));
    top.appendChild(stop);
    li.appendChild(top);

    const meta = [];
    if (job.recipient) meta.push(job.recipient);
    meta.push(fmt(t("replyEmails.attempts"), { n: job.attempts || 0 }));
    const next = replyEmailNextAttemptText(job);
    if (next) meta.push(next);
    li.appendChild(el("div", meta.join(" · "), { class: "muted small" }));

    const note = stopped
      ? fmt(t("replyEmails.reason"), { e: job.lastError || "" })
      : t("replyEmails.explain");
    li.appendChild(el("div", note, { class: "small outbox-error" }));

    if (stopped) {
      const actions = el("div", null, { class: "row outbox-actions" });
      const retry = el("button", t("replyEmails.retry"), {
        class: "small",
        type: "button",
      });
      retry.addEventListener("click", () => retryReplyEmail(job));
      actions.appendChild(retry);
      li.appendChild(actions);
    }
    list.appendChild(li);
  }
}

// The standing banner: a policy is saved but its files never reached the
// broker. It lives on every page (like the queue badge) so it cannot be missed
// on the dashboard, and it opens the panel with the details and the X.
let replyEmailBanner = null;
let replyEmailPoll = null;

function ensureReplyEmailBanner() {
  if (replyEmailBanner || !document.body) return;
  replyEmailBanner = el("button", "", {
    id: "ReplyEmailBanner",
    type: "button",
    class: "reply-email-banner hidden",
    style:
      "position:fixed;left:50%;transform:translateX(-50%);bottom:16px;z-index:9000;" +
      "display:none;align-items:center;gap:8px;max-width:min(680px,92vw);" +
      "padding:8px 14px;border-radius:10px;border:1px solid #e8a29c;" +
      "background:#fde2e1;color:#8b1a12;font-size:13px;font-weight:600;" +
      "cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,0.18);text-align:left;",
  });
  replyEmailBanner.addEventListener("click", () => toggleOutboxPanel(true));
  document.body.appendChild(replyEmailBanner);
}

function renderReplyEmailBanner() {
  ensureReplyEmailBanner();
  if (!replyEmailBanner) return;
  const count = replyEmailsUnsentCount();
  const visible = count > 0 && Boolean(getToken());
  replyEmailBanner.style.display = visible ? "flex" : "none";
  replyEmailBanner.classList.toggle("hidden", !visible);
  if (!visible) return;
  const stopped = replyEmails.every((job) => job.status === "failed");
  replyEmailBanner.replaceChildren(
    el("span", "⚠"),
    el("span", fmt(t("replyEmails.banner"), { n: count })),
    el("span", t("replyEmails.bannerOpen"), {
      style: "margin-left:6px;text-decoration:underline;",
    })
  );
  replyEmailBanner.title = stopped
    ? t("replyEmails.bannerStoppedHint")
    : t("replyEmails.bannerHint");
}

// Load the list once and keep it current: the WS push covers live changes, the
// slow poll covers a dropped socket.
async function initReplyEmails() {
  ensureReplyEmailBanner();
  await loadReplyEmails();
  clearInterval(replyEmailPoll);
  replyEmailPoll = setInterval(() => {
    if (document.hidden) return;
    loadReplyEmails();
  }, 5 * 60 * 1000);
}

function applyOutboxState(state) {
  const previous = outboxState;
  outboxState = state || null;
  // Surface new 401 parking once per change, not on every tick.
  const authNow = (state && state.items || []).some((i) => i.status === "auth");
  const authBefore = (previous && previous.items || []).some((i) => i.status === "auth");
  if (authNow && !authBefore) toast(t("outbox.authToast"), "error");
  // Newly rejected items (validation error, duplicate number, ...).
  const failedBefore = new Set(
    ((previous && previous.items) || [])
      .filter((i) => i.status === "failed")
      .map((i) => i.id)
  );
  if (previous) {
    for (const item of (state && state.items) || []) {
      if (item.status === "failed" && !failedBefore.has(item.id)) {
        toast(
          fmt(t("outbox.failedToast"), { label: item.label, e: item.lastError }),
          "error"
        );
      }
    }
  }
  renderOutboxBadge();
  for (const listener of outboxListeners) {
    try {
      listener(outboxState);
    } catch (err) {
      console.error("Outbox state listener failed:", err);
    }
  }
}

function initOutboxUi() {
  if (!outboxAvailable()) return;
  window.bridge.OnOutboxState(applyOutboxState);
  window.bridge.OnOutboxDelivered(({ item, result } = {}) => {
    if (!item) return;
    const replyError = result && result.replyError;
    if (replyError) {
      toast(
        fmt(t("outbox.deliveredReplyFailed"), { label: item.label, e: replyError }),
        "error"
      );
    } else {
      toast(fmt(t("outbox.deliveredToast"), { label: item.label }), "success");
    }
  });
  window.bridge
    .OutboxGetState()
    .then((state) => {
      // Pick up a fresh login (new token) for requests parked on a 401.
      const token = getToken();
      if (token && state && state.items.some((i) => i.status === "auth")) {
        window.bridge.OutboxUpdateToken(getUsername(), token).catch(() => {});
      }
      applyOutboxState(state);
    })
    .catch((err) => console.error("Failed to load the outbox state:", err));
  // Reply emails the server keeps retrying (a saved policy whose files never
  // reached the broker). Loaded once, then kept current by the socket push.
  initReplyEmails().catch((err) =>
    console.error("Failed to load the queued reply emails:", err)
  );
  // Count down "Next attempt in N s" between state pushes.
  clearInterval(outboxTick);
  outboxTick = setInterval(() => {
    if (outboxState && outboxState.unsentCount && outboxState.nextRetryAt) {
      renderOutboxBadge();
    }
  }, 1000);
  // The OS says the network is back: do not wait for the next 5 s tick.
  window.addEventListener("online", () => {
    window.bridge.OutboxRetryAll(false).catch(() => {});
  });
}

// ---------------------------------------------------------------------------
// Auto-update banner
//
// While electron-updater downloads a release (main process), a strip across the
// top of the window shows the live percentage with a progress line along its
// bottom edge. When the download has finished the strip turns green and carries
// the "Restart now" / "Later" buttons - they replaced the native dialog, which
// interrupted whatever the worker was typing.
//
// The state is owned by the main process (SetupAutoUpdater in main.js) because a
// page change destroys this renderer: every page asks for the current state on
// load and then follows the broadcasts, so the banner is already on screen when
// the next page appears.
// ---------------------------------------------------------------------------
let updateBannerNode = null;
let updateBannerState = null;
let updateBannerPhase = null;

function updateBannerAvailable() {
  return !!(window.bridge && typeof window.bridge.UpdateGetState === "function");
}

// Whole percent downloaded so far, or null while the total size is unknown.
function updateBannerPercent(state) {
  const raw = state ? state.percent : null;
  if (raw === null || raw === undefined) return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value)));
}

// The release name from the main process, with a readable stand-in so a missing
// version never leaves a literal "{version}" in the banner.
function updateBannerVersion(state) {
  const version = state && state.version ? String(state.version).trim() : "";
  return version || t("update.unknownVersion");
}

// Build the banner once. Later updates only rewrite its text and classes, so the
// entrance animation does not restart on every progress tick.
function ensureUpdateBanner() {
  if (updateBannerNode || !document.body) return;
  const box = el("div", null, {
    id: "UpdateBanner",
    class: "update-banner hidden",
    role: "status",
    "aria-live": "polite",
    "aria-atomic": "true",
  });
  box.appendChild(
    el("span", "↓", { class: "update-banner-icon", "aria-hidden": "true" })
  );
  box.appendChild(el("span", "", { class: "update-banner-text" }));
  box.appendChild(el("div", null, { class: "update-banner-actions" }));
  const track = el("div", null, {
    class: "update-banner-track",
    "aria-hidden": "true",
  });
  track.appendChild(el("div", "", { class: "update-banner-fill" }));
  box.appendChild(track);
  document.body.appendChild(box);
  updateBannerNode = box;
}

// "Restart now" / "Later" - only in the finished state. Rebuilt when the phase
// changes (and on a language switch), not on every progress update.
function renderUpdateBannerActions(box, ready) {
  const actions = box.querySelector(".update-banner-actions");
  if (!actions) return;
  actions.replaceChildren();
  if (!ready) return;
  if (!window.bridge || typeof window.bridge.UpdateInstall !== "function") return;

  const restart = el("button", t("update.restartNow"), {
    type: "button",
    class: "update-btn-primary",
  });
  const later = el("button", t("update.later"), {
    type: "button",
    class: "update-btn-later",
  });

  restart.addEventListener("click", async () => {
    restart.disabled = true;
    later.disabled = true;
    restart.textContent = t("update.restarting");
    try {
      const result = await window.bridge.UpdateInstall();
      if (result && result.ok === false) {
        throw new Error(result.error || "Restart refused");
      }
      // The main process quits and installs the update; nothing else to do here.
    } catch (err) {
      console.error("Could not restart for the update:", err);
      restart.disabled = false;
      later.disabled = false;
      restart.textContent = t("update.restartNow");
      toast(t("update.restartFailed"), "error");
    }
  });

  later.addEventListener("click", () => {
    // The banner goes away for this version and the update installs the next
    // time the app closes (autoInstallOnAppQuit in main.js). A newer release
    // asks again.
    Promise.resolve(window.bridge.UpdateDismiss()).catch((err) =>
      console.error("Could not dismiss the update banner:", err)
    );
  });

  actions.appendChild(restart);
  actions.appendChild(later);
}

function renderUpdateBanner() {
  const state = updateBannerState;
  const phase =
    state && state.phase === "ready"
      ? "ready"
      : state && state.phase === "downloading"
        ? "downloading"
        : "idle";
  const visible = phase !== "idle";

  ensureUpdateBanner();
  // The banner covers the top of the window, so the page header (and toasts) are
  // pushed below it while it is on screen - see app.css.
  if (document.documentElement && document.documentElement.classList) {
    document.documentElement.classList.toggle("update-banner-open", visible);
  }

  const box = updateBannerNode;
  if (!box) return;
  box.classList.toggle("hidden", !visible);
  if (!visible) {
    updateBannerPhase = null;
    return;
  }

  const phaseChanged = updateBannerPhase !== phase;
  updateBannerPhase = phase;
  const ready = phase === "ready";
  box.classList.toggle("ready", ready);
  box.classList.toggle("downloading", !ready);

  const percent = ready ? 100 : updateBannerPercent(state);
  const version = updateBannerVersion(state);

  const icon = box.querySelector(".update-banner-icon");
  if (icon) icon.textContent = ready ? "✔" : "↓";
  const text = box.querySelector(".update-banner-text");
  if (text) {
    text.textContent = ready
      ? fmt(t("update.ready"), { version })
      : percent === null
        ? fmt(t("update.downloadingUnknown"), { version })
        : fmt(t("update.downloading"), { version, percent });
  }
  box.title = ready ? t("update.readyHint") : "";

  // The progress line. A download whose total size is unknown sweeps instead of
  // standing at a percentage nobody measured.
  box.classList.toggle("indeterminate", !ready && percent === null);
  const fill = box.querySelector(".update-banner-fill");
  if (fill) fill.style.width = ready || percent === null ? "" : `${percent}%`;

  if (phaseChanged) renderUpdateBannerActions(box, ready);
}

function applyUpdateBannerState(state) {
  updateBannerState = state || null;
  renderUpdateBanner();
}

// Re-render after a language switch: the text and the button labels are
// translated (the progress itself does not change).
function refreshUpdateBanner() {
  if (!updateBannerNode) return;
  updateBannerPhase = null; // rebuild the buttons with the new labels
  renderUpdateBanner();
}

// The banner lives on every page, so this runs wherever common.js is loaded. A
// plain browser (no preload bridge) simply never shows it.
function initUpdateBanner() {
  if (!updateBannerAvailable()) return;
  window.bridge.OnUpdateState(applyUpdateBannerState);
  window.bridge
    .UpdateGetState()
    .then((state) => {
      // A broadcast may already have described a newer moment; it wins.
      if (!updateBannerState) applyUpdateBannerState(state);
    })
    .catch((err) => console.error("Failed to read the update state:", err));
}

// ---------------------------------------------------------------------------
// WebSocket helper for unread-email workflows.
//
// The server authenticates the socket with the same Bearer token used by the
// REST API. Messages sent with `send()` before authentication are queued and
// flushed automatically once the server acknowledges `auth_ok`.
// ---------------------------------------------------------------------------

// Number of consecutive failed handshakes before the worker is told that live
// email updates are unavailable. One or two failures are routine - the hosting
// platform recycles the Node process on deploy - so those stay in the console.
const WS_OUTAGE_REPORT_AFTER = 3;

// A handshake failure triggers a short burst of raw upgrade probes rather than
// a single one. The 307 the app sees is intermittent (edge- or time-specific),
// so one probe usually answers 101 and misses the redirect entirely; a few
// staggered attempts catch its Location header often enough to matter.
const WS_PROBE_ATTEMPTS = 4;
const WS_PROBE_RETRY_MS = 250;

// Timeout bounds for connection setup and background liveness checks.
const WS_HANDSHAKE_TIMEOUT_MS = 12000;
const WS_AUTH_TIMEOUT_MS = 10000;
const WS_PING_INTERVAL_MS = 20000;
const WS_PONG_TIMEOUT_MS = 10000;
const WS_RECONNECT_BASE_MS = 1000;
const WS_RECONNECT_MAX_MS = 20000;

function normalizeWsUrl(rawUrl, baseUrl) {
  try {
    const u = new URL(rawUrl, baseUrl);
    if (u.protocol === "https:") u.protocol = "wss:";
    else if (u.protocol === "http:") u.protocol = "ws:";
    return u.href;
  } catch {
    return null;
  }
}

class UnreadEmailSocket {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.ws = null;
    this.authed = false;
    this.pending = [];
    this.reconnectDelay = WS_RECONNECT_BASE_MS;
    this.reconnectTimer = null;
    this.handshakeTimer = null;
    this.authTimer = null;
    this.pingTimer = null;
    this.pongTimer = null;
    this.lastReceivedAt = 0;
    this.connectStartedAt = 0;
    this.manuallyClosed = false;
    // Consecutive attempts that never reached the authenticated state.
    this.failedAttempts = 0;
    this.outageReported = false;
    this.probing = false;
    this.wsUrl = WS_URL;
    this.diagnoseInFlight = false;
    this.redirectCandidate = null;
    this.redirectSeen = 0;
    // Requests whose reply can arrive as ONE very large WebSocket message (an
    // email attachment's base64 bytes). The server's pong for our heartbeat
    // ping is queued BEHIND such a message on the same connection and can only
    // be read once the whole message has arrived, so a missed pong while one of
    // these is outstanding proves nothing about the connection. The caller's
    // own transfer timeout is the watchdog for that window (see sendPing).
    this.longReplies = 0;

    this._onOnline = () => {
      if (this.manuallyClosed) return;
      this.reconnectDelay = WS_RECONNECT_BASE_MS;
      if (!this.ws) {
        this.reconnectNow();
      } else if (
        this.ws.readyState === WebSocket.CONNECTING &&
        Date.now() - this.connectStartedAt > 3000
      ) {
        this.reconnectNow();
      } else if (this.authed && this.ws.readyState === WebSocket.OPEN) {
        this.sendPing(this.ws, 5000);
      }
    };

    this._onVisibilityChange = () => {
      if (this.manuallyClosed) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      if (!this.ws) {
        this.ensureConnected();
      } else if (
        this.authed &&
        this.ws.readyState === WebSocket.OPEN &&
        Date.now() - this.lastReceivedAt >= WS_PING_INTERVAL_MS
      ) {
        this.sendPing(this.ws, 5000);
      }
    };

    if (typeof window !== "undefined" && window.addEventListener) {
      window.addEventListener("online", this._onOnline);
    }
    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", this._onVisibilityChange);
    }
  }

  clearSocketTimers() {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    if (this.authTimer) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  // A request that may be answered by one very large message is now in flight.
  // While at least one of these is outstanding the pong timeout must not tear
  // the socket down: the reply is on the wire and the pong waits behind it.
  beginLongReply() {
    this.longReplies = (this.longReplies || 0) + 1;
  }

  endLongReply() {
    this.longReplies = Math.max(0, (this.longReplies || 0) - 1);
  }

  startHeartbeat(ws) {
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
    this.pingTimer = setInterval(() => {
      if (this.ws !== ws || !this.authed || ws.readyState !== WebSocket.OPEN) {
        return;
      }
      this.sendPing(ws, WS_PONG_TIMEOUT_MS);
    }, WS_PING_INTERVAL_MS);
  }

  sendPing(ws, timeoutMs = WS_PONG_TIMEOUT_MS) {
    if (this.ws !== ws || !this.authed || ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (this.pongTimer) return;
    const pingSentAt = Date.now();
    try {
      ws.send(JSON.stringify({ type: "ping", ts: pingSentAt }));
    } catch (err) {
      console.warn("Email WebSocket ping send failed; reconnecting:", err);
      this.reconnectNow();
      return;
    }
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      if (this.ws !== ws) return;
      if (this.lastReceivedAt >= pingSentAt) return;
      // A large reply is on the wire (an attachment arriving as ONE message):
      // the server's pong sits behind it on the same connection and cannot be
      // read until the whole message is here. Missing a pong now proves
      // nothing; the attachment's own transfer timeout guards this window and
      // the socket is judged again once it ends.
      if (this.longReplies > 0) return;
      console.warn(
        `Email WebSocket heartbeat timed out after ${timeoutMs} ms; reconnecting`
      );
      this.reconnectNow();
    }, timeoutMs);
  }

  connect() {
    if (this.ws) return;
    this.manuallyClosed = false;
    this.clearSocketTimers();
    // Everything that was in flight died with the previous connection.
    this.longReplies = 0;

    let ws;
    try {
      ws = new WebSocket(this.wsUrl);
    } catch (err) {
      console.error("WebSocket error:", err);
      // A 403/failed upgrade is part of the same incident the HTTP diagnostics
      // track, so record it there too (the browser hides the status code).
      try {
        if (window.Diag && typeof window.Diag.noteWebSocketFailure === "function") {
          window.Diag.noteWebSocketFailure(
            this.wsUrl,
            `constructor failed: ${(err && err.message) || err}`
          );
        }
      } catch {
        // Diagnostics must never break reconnection.
      }
      if (this.handlers.close) this.handlers.close(err);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.connectStartedAt = Date.now();

    // Distinguishes "the handshake never completed" from "an established
    // connection dropped later". Only the former means the upgrade itself was
    // refused (e.g. a 3xx from the reverse proxy instead of 101).
    let opened = false;

    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (this.ws !== ws || opened) return;
      console.warn(
        `Email WebSocket handshake timed out after ${WS_HANDSHAKE_TIMEOUT_MS} ms; aborting`
      );
      try {
        ws.close();
      } catch {
        // ignore
      }
    }, WS_HANDSHAKE_TIMEOUT_MS);

    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      opened = true;
      this.lastReceivedAt = Date.now();
      if (this.handshakeTimer) {
        clearTimeout(this.handshakeTimer);
        this.handshakeTimer = null;
      }
      this.authTimer = setTimeout(() => {
        this.authTimer = null;
        if (this.ws !== ws || this.authed) return;
        console.warn(
          `Email WebSocket auth timed out after ${WS_AUTH_TIMEOUT_MS} ms; reconnecting`
        );
        this.reconnectNow();
      }, WS_AUTH_TIMEOUT_MS);
      try {
        ws.send(
          JSON.stringify({
            type: "auth",
            token: getToken(),
            branch: getBranch(),
          })
        );
      } catch (err) {
        console.error("Failed to authenticate email WebSocket:", err);
      }
    });

    ws.addEventListener("message", (event) => {
      // Ignore late messages from a socket superseded by reconnectNow().
      if (this.ws !== ws) return;
      this.lastReceivedAt = Date.now();
      if (this.pongTimer) {
        clearTimeout(this.pongTimer);
        this.pongTimer = null;
      }
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (err) {
        console.error("Failed to parse email WebSocket message:", err);
        return;
      }

      if (msg.type === "pong") {
        return;
      }

      if (msg.type === "auth_ok") {
        if (this.authTimer) {
          clearTimeout(this.authTimer);
          this.authTimer = null;
        }
        // Reset backoff and outage state only once end-to-end auth succeeds.
        this.reconnectDelay = WS_RECONNECT_BASE_MS;
        this.failedAttempts = 0;
        this.outageReported = false;
        this.authed = true;
        this.startHeartbeat(ws);
        this.flush();
        try {
          if (this.handlers.auth_ok) this.handlers.auth_ok(msg);
        } catch (err) {
          console.error("Email WebSocket auth_ok handler failed:", err);
        }
        return;
      }

      if (msg.type === "auth_error") {
        if (this.authTimer) {
          clearTimeout(this.authTimer);
          this.authTimer = null;
        }
        try {
          if (this.handlers.auth_error) this.handlers.auth_error(msg);
          else redirectToLogin("sessionExpired");
        } finally {
          // The token was rejected: there is no point in retrying.
          this.close();
        }
        return;
      }

      try {
        if (this.handlers[msg.type]) this.handlers[msg.type](msg);
        if (this.handlers["*"]) this.handlers["*"](msg);
      } catch (err) {
        console.error(`Email WebSocket "${msg.type}" handler failed:`, err);
      }
    });

    ws.addEventListener("close", () => {
      // A socket dropped by reconnectNow() must not clobber its replacement.
      if (this.ws !== ws) return;
      this.clearSocketTimers();
      this.ws = null;
      this.authed = false;
      if (this.handlers.close) this.handlers.close();

      if (!opened) {
        // The handshake never completed. This is what a redirect looks like
        // from here: the browser reports "Unexpected response code: 307" (or
        // any other non-101 status) and the socket never opens.
        this.failedAttempts += 1;
        if (
          this.wsUrl !== WS_URL &&
          this.failedAttempts >= WS_OUTAGE_REPORT_AFTER
        ) {
          console.warn(
            `[ws] redirect target ${this.wsUrl} failed ${this.failedAttempts} times; reverting to ${WS_URL}`
          );
          this.wsUrl = WS_URL;
        }
        console.error(
          `Email WebSocket handshake failed for ${this.wsUrl} ` +
            `(attempt ${this.failedAttempts}, retrying in ${this.reconnectDelay} ms)`
        );
        try {
          if (
            window.Diag &&
            typeof window.Diag.noteWebSocketFailure === "function"
          ) {
            window.Diag.noteWebSocketFailure(
              this.wsUrl,
              `handshake failed (attempt ${this.failedAttempts})`
            );
          }
        } catch {
          // Diagnostics must never break reconnection.
        }
        this.reportOutage();
        this.diagnoseHandshakeFailure();
      }
      this.scheduleReconnect();
    });

    ws.addEventListener("error", (event) => {
      // A close event follows and resets connection state. The event itself
      // carries no detail, so log the target URL alongside it: a refused
      // handshake and a dropped connection look identical otherwise.
      console.error(`Email WebSocket error (${this.wsUrl}):`, event);
    });
  }

  /**
   * After several handshakes fail in a row, tell the worker that live email
   * updates are unavailable and work out why. Probing the REST API separates
   * the two causes, which need completely different fixes: the server being
   * down (both fail), versus something blocking only the upgrade - the hosting
   * CDN answering with a redirect, a system proxy, or antivirus TLS
   * inspection (REST works, the socket does not).
   */
  reportOutage() {
    if (this.failedAttempts < WS_OUTAGE_REPORT_AFTER || this.outageReported) {
      return;
    }
    this.outageReported = true;
    toast(t("emailConnUnavailable"), "error");
    this.probeApi();
  }

  async probeApi() {
    if (this.probing) return;
    this.probing = true;
    try {
      const res = await fetch(`${API_BASE}/health`, { cache: "no-store" });
      const body = (await res.text()).trim();
      console.warn(
        "Email WebSocket diagnostic: the REST API is reachable " +
          `(HTTP ${res.status}${body ? ` ${body}` : ""}), so the server is up. ` +
          "Only the WebSocket upgrade is failing, which means it is being " +
          "redirected or blocked by an intermediary between this client and " +
          "the server (hosting CDN, system proxy, or antivirus TLS " +
          "inspection). Retrying automatically."
      );
    } catch (err) {
      console.warn(
        "Email WebSocket diagnostic: the REST API is NOT reachable (" +
          `${err && err.message ? err.message : err}), so the server or the ` +
          "network path to it is down. Retrying automatically."
      );
    } finally {
      this.probing = false;
    }
  }

  // A handshake failed (e.g. "Unexpected response code: 307"). Ask the main
  // process to do a raw upgrade so we can see the status + Location the browser
  // WebSocket API hides. This also tells us WHO is redirecting: `server: hcdn`
  // means Hostinger's CDN; anything else points at a client-side proxy/AV/TLS
  // inspector. A stable redirect target is adopted automatically (the browser
  // refuses to follow WebSocket redirects, so we follow it ourselves).
  //
  // The probe runs a short burst of attempts (not just one) because the 307 is
  // intermittent. Each result is logged with its attempt number, so the
  // incident trail shows the status + Location + server for every try.
  async diagnoseHandshakeFailure() {
    if (!window.bridge || typeof window.bridge.WsHandshakeProbe !== "function") {
      return;
    }
    if (this.diagnoseInFlight) return;
    this.diagnoseInFlight = true;
    try {
      for (let attempt = 1; attempt <= WS_PROBE_ATTEMPTS; attempt++) {
        let r;
        try {
          r = await window.bridge.WsHandshakeProbe();
        } catch (err) {
          console.error("[ws] handshake probe failed:", err);
          r = null;
        }
        if (!r) continue; // bridge-side failure; retry on the next attempt

        // Network-level failures (timeout / connect error) cannot reveal a
        // redirect on a retry, so report once and stop the burst early.
        if (typeof r.status !== "number") {
          console.warn(
            `[ws] handshake probe ${attempt}/${WS_PROBE_ATTEMPTS}: ` +
              `${r.status}${r.error ? ` (${r.error})` : ""} - server unreachable`
          );
          break;
        }

        this.logHandshakeProbeResult(attempt, WS_PROBE_ATTEMPTS, r);

        // Adopt a redirect target once it has been observed consistently. The
        // burst means the 307's Location header is captured even though a
        // single probe usually answers 101.
        if (r.status >= 300 && r.status < 400 && r.location) {
          const normalized = normalizeWsUrl(r.location, this.wsUrl);
          if (normalized) this.registerRedirect(normalized);
          else console.error("[ws] bad redirect location:", r.location);
        }

        if (attempt < WS_PROBE_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, WS_PROBE_RETRY_MS));
        }
      }
    } finally {
      this.diagnoseInFlight = false;
    }
  }

  // Format and log one raw-upgrade probe result. Kept as its own method so the
  // burst can print each attempt's status + Location + server clearly during an
  // incident, instead of a single aggregate line.
  logHandshakeProbeResult(attempt, total, r) {
    const viaHcdn = String(r.server || "").toLowerCase() === "hcdn";
    // Interpret the raw result honestly. A 101 is a *successful* upgrade, so a
    // browser failure that the probe answers with 101 was transient (or hit a
    // different CDN edge) and is NOT a block. Only a 3xx is a redirect; any
    // other non-101 status is a genuine block.
    const verdict =
      r.status === 101
        ? "raw upgrade succeeded - browser failure was transient/edge-specific"
        : r.status >= 300 && r.status < 400
        ? viaHcdn
          ? "redirect from Hostinger CDN"
          : "redirect, NOT hcdn - likely a client-side proxy/AV/TLS inspector"
        : viaHcdn
        ? "blocked by Hostinger CDN"
        : "blocked, NOT hcdn - likely a client-side proxy/AV/TLS inspector";
    console.warn(
      `[ws] handshake probe ${attempt}/${total}: status=${r.status}` +
        (r.location ? ` location=${r.location}` : "") +
        (r.server ? ` server=${r.server}` : "") +
        (r.requestId ? ` requestId=${r.requestId}` : "") +
        `  (${verdict})`
    );
  }

  // Follow a redirect target only after seeing it twice in a row (a single
  // observation could be a one-off; two means the CDN is consistently pointing
  // somewhere else and we should stop fighting it).
  registerRedirect(target) {
    const normalized = normalizeWsUrl(target, this.wsUrl);
    if (!normalized || normalized === this.wsUrl) return;
    if (this.redirectCandidate !== normalized) {
      this.redirectCandidate = normalized;
      this.redirectSeen = 1;
      return;
    }
    this.redirectSeen += 1;
    if (this.redirectSeen >= 2) {
      console.warn(`[ws] adopting stable redirect target: ${normalized}`);
      this.wsUrl = normalized;
      this.redirectCandidate = null;
      this.redirectSeen = 0;
      this.reconnectNow();
    }
  }

  // True when a message sent now goes straight to the server instead of being
  // queued. Request/response flows (e.g. claiming an email) need this: a
  // queued request gives the user no feedback until the socket reconnects.
  isReady() {
    return Boolean(
      this.authed && this.ws && this.ws.readyState === WebSocket.OPEN
    );
  }

  // Skip the remaining backoff delay when no connection attempt is in
  // progress (the user is actively waiting on the socket). Also replaces a
  // socket that has been stuck in CONNECTING for several seconds or probes an
  // idle connection.
  ensureConnected() {
    if (this.manuallyClosed) return;
    if (!this.ws) {
      this.reconnectNow();
      return;
    }
    if (
      this.ws.readyState === WebSocket.CLOSING ||
      this.ws.readyState === WebSocket.CLOSED
    ) {
      this.reconnectNow();
      return;
    }
    if (
      this.ws.readyState === WebSocket.CONNECTING &&
      Date.now() - this.connectStartedAt > 5000
    ) {
      this.reconnectNow();
      return;
    }
    if (
      this.authed &&
      this.ws.readyState === WebSocket.OPEN &&
      Date.now() - this.lastReceivedAt >= WS_PING_INTERVAL_MS
    ) {
      this.sendPing(this.ws, 4000);
    }
  }

  // Drop the current connection - which may be half-open: readyState still
  // OPEN while the network path is dead, so sends vanish silently - and open
  // a fresh one immediately.
  reconnectNow() {
    if (this.manuallyClosed) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearSocketTimers();
    const old = this.ws;
    this.ws = null;
    this.authed = false;
    if (old) {
      try {
        old.close();
      } catch {
        // ignore
      }
    }
    this.reconnectDelay = WS_RECONNECT_BASE_MS;
    this.connect();
  }

  scheduleReconnect() {
    if (this.manuallyClosed || this.reconnectTimer) return;
    // Add +/-20% jitter so multiple clients / tabs do not reconnect in lockstep.
    const jitter = 0.8 + Math.random() * 0.4;
    const delay = Math.max(250, Math.round(this.reconnectDelay * jitter));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
    this.reconnectDelay = Math.min(
      this.reconnectDelay * 2,
      WS_RECONNECT_MAX_MS
    );
  }

  // Send (or queue until authenticated) an email WebSocket message. Errors are
  // logged here and re-thrown so every caller can guard the send with its own
  // try/catch and tell the worker what failed.
  send(obj) {
    if (this.authed && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(obj));
      } catch (err) {
        console.error("Failed to send email WebSocket message:", err);
        throw err;
      }
    } else {
      this.pending.push(obj);
    }
  }

  // Queued messages are flushed from the socket's own message handler, where
  // there is no caller to re-throw to, so failures are reported directly.
  flush() {
    flushDurableEmailWsActions(this);
    while (
      this.authed &&
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      this.pending.length
    ) {
      try {
        this.ws.send(JSON.stringify(this.pending.shift()));
      } catch (err) {
        reportError(
          "Failed to flush queued email WebSocket message",
          err,
          "emailSendFailed"
        );
        break;
      }
    }
  }

  close() {
    this.manuallyClosed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.clearSocketTimers();
    if (typeof window !== "undefined" && window.removeEventListener) {
      window.removeEventListener("online", this._onOnline);
    }
    if (typeof document !== "undefined" && document.removeEventListener) {
      document.removeEventListener("visibilitychange", this._onVisibilityChange);
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
    }
    this.ws = null;
    this.authed = false;
    this.pending = [];
    this.longReplies = 0;
  }
}

// Apply translations once the static DOM is parsed (scripts are deferred).
translatePage();
// Queued-requests badge on every page (scripts are deferred: body exists).
initOutboxUi();
// Auto-update banner (hidden unless a release is being downloaded / is ready).
initUpdateBanner();
