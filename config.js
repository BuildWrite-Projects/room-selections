/* Room Selections — connection settings.
   Same Supabase project as Job Book and Field Measure. These two values are meant
   to be public: the publishable key can only do what the database's Row Level
   Security policies allow. Never put a key labelled "secret" in this file. */
window.RS_CONFIG = {
  supabaseUrl: 'https://hnrwtrwatephqeifnbia.supabase.co',
  supabaseKey: 'sb_publishable_7EEnUfnh1z2OQ68F3GbEKA_cmyZ5WjP',
  jobbookBook: 'ra',                  // Job Book book that selections jobs are picked from (Roberts & Associates)
  bucket: 'selections-originals'      // private storage for original imported files
};
