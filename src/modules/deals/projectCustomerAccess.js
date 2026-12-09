export const isProjectSalesManager = user => ['SALES_MANAGER', 'MANAGER'].includes(user?.role);

export function assignedCustomerProjectIds(user) {
  if (!Array.isArray(user?.allowed_project_ids)) return [];
  return [...new Set(user.allowed_project_ids.map(String).filter(id => /^[1-9]\d*$/.test(id)))];
}

export function sameDealOwner(user, deal) {
  return deal.responsible_user_id != null && String(deal.responsible_user_id) === String(user.id);
}

export function restrictCustomerProjects(query, projectIds) {
  if (projectIds == null) return query;
  return query.in('units.floors.sections.buildings.project_id', projectIds)
    .is('units.floors.sections.buildings.projects.archived_at', null);
}

const overviewFields = [
  'id', 'lead_id', 'responsible_user_id', 'lead_name', 'lead_phone', 'lead_secondary_phone',
  'manager_name', 'project_id', 'project_name', 'project_currency', 'building_name', 'floor_number',
  'unit_number', 'unit_kind', 'unit_rooms', 'area_m2_x100', 'contract_number', 'status', 'payment_type',
  'currency', 'deal_date', 'created_at', 'signed_at', 'reservation_expires_at', 'is_reservation_expired',
  'base_price_minor', 'discount_minor', 'final_price_minor', 'price_per_m2_minor', 'down_payment_minor',
  'down_payment_covered_minor', 'down_payment_remaining_minor', 'total_paid_minor', 'paid_amount_minor',
  'remaining_debt_minor', 'overdue_amount_minor', 'overdue_schedule_count', 'paid_percent', 'schedules'
];

export function projectCustomerDeal(user, deal) {
  if (sameDealOwner(user, deal)) return deal;
  const overview = Object.fromEntries(overviewFields.map(field => [field, deal[field]]));
  return {
    ...overview,
    project_read_only: true,
    payments: deal.payments?.filter(payment => payment.status !== 'VOIDED').map(payment => ({
      id: payment.id,
      amount_minor: payment.amount_minor,
      payment_date: payment.payment_date,
      method: payment.method,
      status: payment.status
    }))
  };
}
