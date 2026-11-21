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
    state: {
        loading: 'Loading …',
        anonymous: 'You are not logged in to ChurchTools. Please log in and reload the page.',
        ctError: 'ChurchTools could not be read. Please try again later.',
        noAccess: 'You have no access to this extension. Please contact your ChurchTools administration.',
        newerSchema: 'The stored settings come from a newer version of the extension. Please update the extension.',
        duplicates: 'Settings or access are stored more than once. Please clean them up in ChurchTools.',
        setupWaiting: 'The extension is being set up. Please contact your ChurchTools administration.',
        missingRights: 'You lack the rights for this.',
    },
    placeholder: {
        text: 'This page is still being built.',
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
