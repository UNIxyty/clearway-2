// The phone pages by name (design "Mobile Pages v3"). Tiny and import-free on purpose: the phone core reads this list
// to route, so a client's chunk never has to pull staff.jsx (and with it the console) to know which names are staff's.
export const STAFF_PAGES = ['notam', 'limits', 'important', 'more', 'operators', 'aircraft', 'caa', 'reports', 'wall-settings', 'service-status', 'airports'];   // airports: Airport info (v4), its own file; also a client's with the Airport search switch (PhoneApp.jsx) file (pages/airports.jsx)
export const COMMON_PAGES = ['settings', 'clocks', 'account'];
