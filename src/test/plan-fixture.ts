/** Deliberately small test-only catalog. Production definitions exist only in suite_plans. */
export const planRowFixture = {
  key: "starter", name: "Isolated test plan", description: "Fixture, not a commercial offer", active: true, display_order: 1,
  currency: "EUR", price_monthly_cents: null, price_yearly_cents: null,
  max_hotels: 1, max_rooms: 20, max_users: 5, api_requests_per_minute: 30,
  modules: ["hotel", "reservas", "tareas"], integrations: [], features: [], commercial_terms: "Test only",
  included_hotels: 1, additional_hotel_price_monthly_cents: null, additional_hotel_price_yearly_cents: null,
};