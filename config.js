// Public front-end config. Safe to commit: the anon key is meant to be public and
// is constrained by Row Level Security (see supabase/schema.sql).
// Fill these in after creating your free Supabase project (Settings -> API).
window.NBK_CONFIG = {
  SUPABASE_URL: "https://pqbrcbvlhofbcrrymfam.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_IgwmzU6sYcOR9XGNKfJMhw_OVVi4GD4",
  // Web Push public key (public by design). The private half is the VAPID_PRIVATE_KEY GitHub secret.
  VAPID_PUBLIC_KEY: "BJAwWMOtGvDpVqsPUPdXmj5ZB5hk7_k2riBu_qyrJJCqGeLdwlp_EoiwNQSi2-ubT-8kkVO5Zw-P-vW6qN7X0ic",
};
