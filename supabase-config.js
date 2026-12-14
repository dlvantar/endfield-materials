/*
 * Endfield Materials — public Supabase configuration.
 * The publishable key is safe to expose; RLS protects orders.
 */
window.EFB_SUPABASE = Object.freeze({
  url: 'https://qydnwxnpcmroktxcpgjf.supabase.co',
  key: 'sb_publishable_-ht-WuXT7ZnwoyjnZRkk5A_7M3YRNZ6',
  materialsTable: 'materials',
  ordersTable: 'material_orders',
  functionsUrl: 'https://qydnwxnpcmroktxcpgjf.supabase.co/functions/v1',

  // Public orders require a linked Discord or PrUn forum identity.
  discordAuthRequired: true,
  fluxerAuthEnabled: true
});
