/** German texts (informal „du“). `en.ts` must have the same keys (`tests/i18n/keys.test.ts`). */
export default {
    nav: {
        label: 'Bereiche',
        guests: 'WLAN-Gäste',
        settings: 'Einstellungen',
        about: 'Über',
    },
    state: {
        loading: 'Lädt …',
        anonymous: 'Du bist nicht bei ChurchTools angemeldet. Bitte melde dich an und lade die Seite neu.',
        ctError: 'ChurchTools konnte nicht gelesen werden. Bitte versuche es später noch einmal.',
        noAccess: 'Du hast keinen Zugriff auf diese Erweiterung. Bitte wende dich an deine ChurchTools-Administration.',
        newerSchema: 'Die gespeicherten Einstellungen stammen aus einer neueren Version der Erweiterung. Bitte aktualisiere die Erweiterung.',
        duplicates: 'Einstellungen oder Zugriffe sind mehrfach gespeichert. Bitte bereinige sie in ChurchTools.',
        setupWaiting: 'Die Erweiterung wird gerade eingerichtet. Bitte wende dich an deine ChurchTools-Administration.',
        missingRights: 'Dafür fehlen dir die Rechte.',
    },
    placeholder: {
        text: 'Diese Seite wird noch gebaut.',
    },
    notFound: {
        title: 'Seite nicht gefunden',
        back: 'Zurück zu den WLAN-Gästen',
    },
    about: {
        intro: 'Informationen zu dieser Erweiterung.',
        extensionVersion: 'Version der Erweiterung: {version}',
    },
    status: {
        active: 'Aktiv bis {to}',
        upcoming: 'Ab {from} · bis {to}',
        upcomingOpen: 'Ab {from}',
        expired: 'Abgelaufen am {to}',
        permanentSince: 'Dauerzugang · seit {date}',
        permanentFrom: 'Dauerzugang · ab {from}',
    },
};
