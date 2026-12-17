// Sign-in settings for My Kitchen (optional).
// Leave both values empty to keep sign-in switched off; everything else in
// the app works the same without it.
//
// To switch sign-in on, paste in your Supabase project's values from
// Supabase dashboard → Project Settings → API (or the "Connect" button):
//   url     — the Project URL, like https://abcdefghijklm.supabase.co
//   anonKey — the "anon" / "publishable" key (it is meant to be public;
//             never paste the "service_role" / "secret" key here)
//   signIn  — 'password' for now (email + password; works with Supabase's
//             default emails). Switch to 'code' once custom email (SMTP) is
//             set up and the email templates send {{ .Token }}.
window.ROOTS_SUPABASE = {
  url: 'https://syecdxhbcthhelqsbctr.supabase.co',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN5ZWNkeGhiY3RoaGVscXNiY3RyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY4Nzg2NjIsImV4cCI6MjExMjQ1NDY2Mn0.DAeyyFO8W13tW3QOrkE5ID0rbQMFdA3aCXquCx4Jsbo',
  signIn: 'password'
};
