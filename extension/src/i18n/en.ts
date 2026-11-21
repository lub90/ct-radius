import type de from './de';

type Messages<T> = { [K in keyof T]: T[K] extends string ? string : Messages<T[K]> };

/** English texts; same keys as `de.ts`. */
const en: Messages<typeof de> = {
    nav: {
        label: 'Areas',
        guests: 'Wi-Fi guests',
        settings: 'Settings',
        about: 'About',
    },
    notFound: {
        title: 'Page not found',
        back: 'Back to the Wi-Fi guests',
    },
    about: {
        intro: 'Information about this extension.',
        extensionVersion: 'Extension version: {version}',
    },
    status: {
        active: 'Active until {to}',
        upcoming: 'From {from} · until {to}',
        upcomingOpen: 'From {from}',
        expired: 'Expired on {to}',
        permanentSince: 'Permanent access · since {date}',
        permanentFrom: 'Permanent access · from {from}',
    },
};

export default en;
