/**
 * translations.ts - Application UI Localization Dictionary (English & Hindi)
 * English ('en') is the default; Hindi ('hi' / हिन्दी) is selectable in Settings.
 */

export type UILanguage = 'en' | 'hi' | 'pa';

export const UI_LANGUAGE_STORAGE_KEY = 'akhar_ui_language';
export const DEFAULT_UI_LANGUAGE: UILanguage = 'en';

export const UI_LANGUAGE_OPTIONS: { value: UILanguage; label: string; nativeLabel: string }[] = [
  { value: 'en', label: 'English', nativeLabel: 'English (Default)' },
  { value: 'hi', label: 'Hindi', nativeLabel: 'हिन्दी' },
  { value: 'pa', label: 'Punjabi', nativeLabel: 'ਪੰਜਾਬੀ' },
];

export const TRANSLATIONS = {
  en: {
    // App & General
    'app.name': 'AkharStudio',
    'app.tagline': 'Offline-First · Punjabi & Hindi Screenwriting Studio',
    'common.close': 'Close',
    'common.cancel': 'Cancel',
    'common.save': 'Save',
    'common.saved': 'Saved',
    'common.saving': 'Saving…',
    'common.unsaved': 'Unsaved',
    'common.delete': 'Delete',
    'common.edit': 'Edit',
    'common.add': 'Add',
    'common.done': 'Done',
    'common.retry': 'Retry',
    'common.search': 'Search',
    'common.clear': 'Clear',
    'common.loading': 'Loading…',
    'common.error': 'Error',
    'common.none': 'None',
    'common.default': 'Default',
    'common.on': 'On',
    'common.off': 'Off',
    'common.yes': 'Yes',
    'common.no': 'No',
    'common.continue': 'Continue',
    'common.confirm': 'Confirm',
    'common.back': 'Back',
    'common.next': 'Next',
    'common.previous': 'Previous',
    'common.replace': 'Replace',
    'common.replaceAll': 'Replace all',

    // Header & Navigation
    'header.openLibrary': 'Projects',
    'header.find': 'Find & Replace',
    'header.export': 'Export',
    'header.titlePage': 'Title Page',
    'header.keyboard': 'On-screen keyboard',
    'header.undo': 'Undo',
    'header.redo': 'Redo',
    'header.newTab': 'New script tab',
    'header.account': 'Account',
    'header.signIn': 'Sign in',
    'header.tools': 'Tools',
    'header.settings': 'Settings',

    // Sidebar Tabs
    'sidebar.tab.scenes': 'Scenes',
    'sidebar.tab.tools': 'Tools',
    'sidebar.tab.settings': 'Settings',
    'sidebar.scenes.empty': 'No scenes yet',
    'sidebar.scenes.emptyHint': 'Add a Scene Heading (INT. or EXT.) to build your outline.',
    'sidebar.scenes.searchPlaceholder': 'Filter scenes…',
    'sidebar.scenes.noMatch': 'No matching scenes',
    'sidebar.scenes.noMatchHint': 'Try another spelling, or search by location, like INT. or EXT.',

    // Language & Input Mode
    'tools.language.title': 'Writing language',
    'tools.language.punjabi': 'ਪੰਜਾਬੀ',
    'tools.language.hindi': 'हिन्दी',
    'tools.language.english': 'English',
    'tools.language.help.pa': 'Phonetic transliteration: type in Roman letters, get Gurmukhi.',
    'tools.language.help.hi': 'Phonetic transliteration: type in Roman letters, get Devanagari.',
    'tools.language.help.en': 'Direct English typing without transliteration.',

    // Formatting & Characters
    'tools.formatting.title': 'Formatting',
    'tools.formatting.contd': 'Dialogue split markers',
    'tools.formatting.contd.none': 'None (clean split, default)',
    'tools.formatting.contd.more_only': "More only ((MORE) at bottom)",
    'tools.formatting.contd.contd_only': "Cont'd only ((CONT'D) at top)",
    'tools.formatting.contd.both': "Both ((MORE) and (CONT'D))",
    'tools.formatting.contd.reprint_name': "Reprint speaker name (without (CONT'D))",
    'tools.characters.title': 'Characters',
    'tools.characters.highlight': 'Highlight characters',
    'tools.characters.highlightDesc': 'Colour the dialogue of chosen characters.',
    'tools.characters.choose': 'Choose characters',
    'tools.writing.title': 'Writing tools',
    'tools.writing.romanToGurmukhi': 'Roman Punjabi to Gurmukhi',
    'tools.writing.romanToDevanagari': 'Roman Hindi to Devanagari',
    'tools.writing.customDict': 'Custom dictionary',
    'tools.writing.keyboard': 'On-screen keyboard',

    // Settings Tab
    'settings.account.title': 'Account & Cloud',
    'settings.appearance.title': 'Appearance',
    'settings.appearance.theme': 'Theme',
    'settings.appearance.theme.dark': 'Dark',
    'settings.appearance.theme.darker': 'Darker',
    'settings.appearance.theme.light': 'Light',
    'settings.language.title': 'Application Language',
    'settings.language.label': 'Interface language',
    'settings.language.help': 'Changes menus, dialogs, toolbars, and settings.',
    'settings.defaultLanguage.title': 'Default Language',
    'settings.defaultLanguage.label': 'Default writing language for new projects',
    'settings.defaultLanguage.help': 'Applies to new projects only. Existing projects keep their own language.',
    'settings.defaultLanguage.punjabi': 'Punjabi (Gurmukhi)',
    'settings.defaultLanguage.hindi': 'Hindi (Devanagari)',
    'settings.defaultLanguage.english': 'English',
    'settings.defaultLanguage.error': 'Could not save default language. Please try again.',
    'settings.editor.title': 'Editor',
    'settings.editor.paperSize': 'Paper size',
    'settings.editor.paperSize.letter': 'US Letter (8.5 × 11 in)',
    'settings.editor.paperSize.a4': 'A4 (210 × 297 mm)',
    'settings.editor.spellcheck': 'Spellcheck',
    'settings.editor.spellcheckDesc': 'Highlight misspelled words in English, Hindi, and Punjabi.',
    'settings.editor.wordCount': 'Show word count',
    'settings.editor.autosave': 'Autosave',
    'settings.editor.autosaveDesc': 'Automatically save changes while you write.',
    'settings.help.title': 'Help & Diagnostics',
    'settings.help.shortcuts': 'Keyboard shortcuts',
    'settings.help.about': 'About AkharStudio',
    'settings.help.diagnostics': 'Diagnostics',

    // Screenplay Elements
    'element.scene_heading': 'Scene Heading',
    'element.action': 'Action',
    'element.character': 'Character',
    'element.parenthetical': 'Parenthetical',
    'element.dialogue': 'Dialogue',
    'element.transition': 'Transition',
    'element.shot': 'Shot',

    // Welcome Screen
    'welcome.newScript': 'New Script',
    'welcome.openFile': 'Open File…',
    'welcome.restoreBackup': 'Restore…',
    'welcome.recentScripts': 'Recent Scripts',
    'welcome.noRecent': 'No recent scripts yet',
    'welcome.noRecentHint': 'Create a new script or open an existing .scriptproject or .fountain file.',
    'welcome.today': 'Today',
    'welcome.yesterday': 'Yesterday',
    'welcome.thisWeek': 'This week',
    'welcome.earlier': 'Earlier',
    'welcome.restoreSession': 'Restore previous session',

    // Export Modal
    'export.title': 'Export',
    'export.area': 'Export area',
    'export.area.entire': 'Entire script',
    'export.area.pages': 'Selected pages',
    'export.area.scenes': 'Selected scenes',
    'export.area.highlighted': 'Highlighted text',
    'export.area.characters': 'Character sheet',
    'export.includeTitlePage': 'Include title page',
    'export.exportPdf': 'Export PDF',
    'export.exporting': 'Exporting…',
    'export.exportedPdf': 'Exported PDF',
    'export.failed': "Couldn't export. Check disk space and try again.",
    'export.otherFormats': 'Other formats',
    'export.plainText': 'Plain Text (.txt)',
    'export.fountain': 'Fountain (.fountain)',
    'export.nativeProject': 'Akhar Project (.scriptproject)',
    'export.databaseBackup': 'Full Database Backup',

    // Find & Replace
    'find.placeholder': 'Find in script...',
    'find.replacePlaceholder': 'Replace with...',
    'find.caseSensitive': 'Match case',
    'find.wholeWord': 'Whole word',
    'find.noResults': 'No results',

    // Custom Dictionary
    'dict.title': 'Custom Dictionary',
    'dict.empty': 'No custom words yet',
    'dict.emptyHint': 'Teach the converter names, places and spellings it gets wrong. They work offline and apply as you type.',
    'dict.romanLabel': 'Roman spelling',
    'dict.targetLabel': 'Script word',
    'dict.addWord': 'Add word',

    // About Modal
    'about.title': 'About',
    'about.version': 'Version {version}',
    'about.description': 'A desktop-first, local-first screenplay editor engineered for writers, screenplays, and cinematic narratives in Gurmukhi, Devanagari (Hindi), and English.',
    'about.createdBy': 'Created By',

    // Notifications & Errors
    'notify.saved': 'Project saved',
    'notify.saveError': 'Failed to save project',
    'notify.exportSuccess': 'Export completed successfully',
    'notify.exportError': 'Export failed',
    'notify.languageChanged': 'Application language updated',

    // Additional Settings, Header, Toolbars & Modals
    'settings.paper.title': 'Paper format',
    'settings.paper.a4': 'A4',
    'settings.paper.letter': 'US Letter',
    'settings.paper.helpA4': 'A4 is the default. Changing size re-flows pagination, so page numbers may shift.',
    'settings.paper.helpLetter': 'US Letter is the standard for American productions. Changing size re-flows pagination, so page numbers may shift.',
    'settings.theme.helpDark': 'The default studio look.',
    'settings.theme.helpDarker': 'Dark, with deeper blacks. Easier in a dim room.',
    'settings.theme.helpLight': 'A white page with black text, for daylight.',
    'header.projects': 'Projects',
    'header.search': 'Search',
    'header.newScript': 'New script',
    'welcome.subtitle': 'Local-first screenplay studio',
    'welcome.openRecentHint': 'Open a recent script or start something new.',
    'welcome.deleteProject': 'Delete project',
    'export.paperSize': 'Paper size',
    'export.printTitlePage': 'Include title page',
    'export.characterSheetDesc': 'Generates a summary table of all speaking characters, dialogue counts, word counts, and first scene appearances.',
    'shortcuts.title': 'Keyboard Shortcuts',
    'library.title': 'Projects',
    'library.empty': 'No saved projects yet',
    'library.searchPlaceholder': 'Search projects…',
    'close.title': 'Unsaved changes',
    'close.message': 'Do you want to save your changes before closing?',
    'close.saveAndClose': 'Save & Close',
    'close.discard': 'Discard',
    'recovery.title': 'Session Recovery',
    'recovery.restore': 'Restore',
    'recovery.discard': 'Discard',
    'keyboard.gurmukhiTitle': 'Punjabi (Gurmukhi) Keyboard',
    'keyboard.devanagariTitle': 'Hindi (Devanagari) Keyboard',
    'keyboard.shift': 'Shift',
    'keyboard.space': 'Space',
    'keyboard.backspace': 'Backspace',

    // Automatic Offline Backup & Recovery
    'backup.navTitle': 'Backup',
    'backup.section.schedule': 'Automatic Backup',
    'backup.frequency.label': 'Automatic backup frequency',
    'backup.frequency.desc': 'Automatically snapshots your local screenplay database, assets, revisions, and custom dictionary.',
    'backup.frequency.disabled': 'Disabled',
    'backup.frequency.every_6_hours': 'Every 6 hours',
    'backup.frequency.every_12_hours': 'Every 12 hours',
    'backup.frequency.daily': 'Daily',
    'backup.frequency.every_3_days': 'Every 3 days',
    'backup.frequency.weekly': 'Weekly',
    'backup.status.label': 'Automatic backup status',
    'backup.status.idle': 'Ready',
    'backup.status.running': 'Backing up…',
    'backup.status.success': 'Healthy',
    'backup.status.failed': 'Failed',
    'backup.status.unavailable': 'Destination unavailable',
    'backup.status.disabled': 'Automatic backups disabled',
    'backup.lastSuccess.label': 'Last successful backup',
    'backup.lastSuccess.never': 'Never',
    'backup.nextScheduled.label': 'Next scheduled backup',
    'backup.nextScheduled.disabled': 'Disabled',
    'backup.retained.label': 'Backups currently retained',
    'backup.retained.count': '{count} of {max} retained',
    'backup.destination.label': 'Current backup destination',
    'backup.actions.openFolder': 'Open Backup Folder',
    'backup.actions.changeLocation': 'Change Backup Location',
    'backup.actions.createNow': 'Create Backup Now',
    'backup.actions.creating': 'Creating backup…',
    'backup.actions.restore': 'Restore Backup',
    'backup.actions.restoring': 'Restoring…',
    'backup.security.title': 'Encryption & Recovery',
    'backup.security.encryptedAccount': 'Account-bound AES-256-GCM encryption active',
    'backup.security.anonymous': 'Anonymous mode (unencrypted, SHA-256 verified)',
    'backup.passphrase.title': 'Cross-device recovery passphrase',
    'backup.passphrase.desc': 'Optional passphrase so encrypted backups can also be restored on another machine or after reinstalling the OS.',
    'backup.passphrase.set': 'Set recovery passphrase',
    'backup.passphrase.update': 'Update passphrase',
    'backup.passphrase.clear': 'Remove passphrase',
  },

  hi: {
    // App & General
    'app.name': 'अक्षरस्टूडियो',
    'app.tagline': 'ऑफ़लाइन-फ़र्स्ट · पंजाबी एवं हिन्दी पटकथा स्टूडियो',
    'common.close': 'बंद करें',
    'common.cancel': 'रद्द करें',
    'common.save': 'सहेजें',
    'common.saved': 'सहेजा गया',
    'common.saving': 'सहेजा जा रहा है…',
    'common.unsaved': 'असहेजा',
    'common.delete': 'हटाएं',
    'common.edit': 'संपादित करें',
    'common.add': 'जोड़ें',
    'common.done': 'पूर्ण',
    'common.retry': 'पुनः प्रयास करें',
    'common.search': 'खोजें',
    'common.clear': 'साफ़ करें',
    'common.loading': 'लोड हो रहा है…',
    'common.error': 'त्रुटि',
    'common.none': 'कोई नहीं',
    'common.default': 'डिफ़ॉल्ट',
    'common.on': 'चालू',
    'common.off': 'बंद',
    'common.yes': 'हाँ',
    'common.no': 'नहीं',
    'common.continue': 'जारी रखें',
    'common.confirm': 'पुष्टि करें',
    'common.back': 'पीछे',
    'common.next': 'अगला',
    'common.previous': 'पिछला',
    'common.replace': 'बदलें',
    'common.replaceAll': 'सभी बदलें',

    // Header & Navigation
    'header.openLibrary': 'प्रोजेक्ट्स',
    'header.find': 'खोजें और बदलें',
    'header.export': 'निर्यात करें',
    'header.titlePage': 'शीर्षक पृष्ठ',
    'header.keyboard': 'ऑन-स्क्रीन कीबोर्ड',
    'header.undo': 'पूर्ववत करें',
    'header.redo': 'फिर से करें',
    'header.newTab': 'नया स्क्रिप्ट टैब',
    'header.account': 'खाता',
    'header.signIn': 'साइन इन करें',
    'header.tools': 'उपकरण',
    'header.settings': 'सेटिंग्स',

    // Sidebar Tabs
    'sidebar.tab.scenes': 'दृश्य',
    'sidebar.tab.tools': 'उपकरण',
    'sidebar.tab.settings': 'सेटिंग्स',
    'sidebar.scenes.empty': 'अभी कोई दृश्य नहीं है',
    'sidebar.scenes.emptyHint': 'अपनी रूपरेखा बनाने के लिए एक दृश्य शीर्षक (INT. या EXT.) जोड़ें।',
    'sidebar.scenes.searchPlaceholder': 'दृश्य फ़िल्टर करें…',
    'sidebar.scenes.noMatch': 'कोई मिलता-जुलता दृश्य नहीं',
    'sidebar.scenes.noMatchHint': 'कोई अन्य वर्तनी आज़माएं, या INT. अथवा EXT. जैसे स्थान से खोजें।',

    // Language & Input Mode
    'tools.language.title': 'लेखन भाषा',
    'tools.language.punjabi': 'ਪੰਜਾਬੀ',
    'tools.language.hindi': 'हिन्दी',
    'tools.language.english': 'English',
    'tools.language.help.pa': 'ध्वन्यात्मक लिप्यंतरण: रोमन अक्षरों में लिखें, गुरमुखी प्राप्त करें।',
    'tools.language.help.hi': 'ध्वन्यात्मक लिप्यंतरण: रोमन अक्षरों में लिखें, देवनागरी प्राप्त करें।',
    'tools.language.help.en': 'बिना लिप्यंतरण के सीधे अंग्रेज़ी टाइपिंग।',

    // Formatting & Characters
    'tools.formatting.title': 'फ़ॉर्मेटिंग',
    'tools.formatting.contd': 'संवाद विभाजन चिह्न',
    'tools.formatting.contd.none': 'कोई नहीं (साफ़ विभाजन, डिफ़ॉल्ट)',
    'tools.formatting.contd.more_only': 'केवल (MORE) नीचे',
    'tools.formatting.contd.contd_only': "केवल (CONT'D) ऊपर",
    'tools.formatting.contd.both': "दोनों ((MORE) और (CONT'D))",
    'tools.formatting.contd.reprint_name': "वक्ता का नाम पुनः लिखें (बिना (CONT'D))",
    'tools.characters.title': 'पात्र',
    'tools.characters.highlight': 'पात्रों को हाइलाइट करें',
    'tools.characters.highlightDesc': 'चुने गए पात्रों के संवाद को रंग दें।',
    'tools.characters.choose': 'पात्र चुनें',
    'tools.writing.title': 'लेखन उपकरण',
    'tools.writing.romanToGurmukhi': 'रोमन पंजाबी से गुरमुखी',
    'tools.writing.romanToDevanagari': 'रोमन हिन्दी से देवनागरी',
    'tools.writing.customDict': 'कस्टम शब्दकोश',
    'tools.writing.keyboard': 'ऑन-स्क्रीन कीबोर्ड',

    // Settings Tab
    'settings.account.title': 'खाता और क्लाउड',
    'settings.appearance.title': 'दिखावट',
    'settings.appearance.theme': 'थीम',
    'settings.appearance.theme.dark': 'डार्क',
    'settings.appearance.theme.darker': 'गहरा डार्क',
    'settings.appearance.theme.light': 'लाइट',
    'settings.language.title': 'एप्लिकेशन भाषा',
    'settings.language.label': 'इंटरफ़ेस भाषा',
    'settings.language.help': 'मेनू, संवाद, टूलबार और सेटिंग्स की भाषा बदलता है।',
    'settings.defaultLanguage.title': 'डिफ़ॉल्ट लेखन भाषा',
    'settings.defaultLanguage.label': 'नए प्रोजेक्ट के लिए डिफ़ॉल्ट लेखन भाषा',
    'settings.defaultLanguage.help': 'केवल नए प्रोजेक्ट पर लागू होता है। मौजूदा प्रोजेक्ट अपनी भाषा बनाए रखते हैं।',
    'settings.defaultLanguage.punjabi': 'पंजाबी (गुरमुखी)',
    'settings.defaultLanguage.hindi': 'हिन्दी (देवनागरी)',
    'settings.defaultLanguage.english': 'अंग्रेज़ी',
    'settings.defaultLanguage.error': 'डिफ़ॉल्ट भाषा सहेजी नहीं जा सकी। कृपया पुनः प्रयास करें।',
    'settings.editor.title': 'संपादक',
    'settings.editor.paperSize': 'पृष्ठ का आकार',
    'settings.editor.paperSize.letter': 'यूएस लेटर (8.5 × 11 इंच)',
    'settings.editor.paperSize.a4': 'A4 (210 × 297 मिमी)',
    'settings.editor.spellcheck': 'वर्तनी जांच (स्पेलचेक)',
    'settings.editor.spellcheckDesc': 'अंग्रेज़ी, हिन्दी और पंजाबी में गलत वर्तनी वाले शब्दों को चिह्नित करें।',
    'settings.editor.wordCount': 'शब्द गणना दिखाएं',
    'settings.editor.autosave': 'ऑटोसेव',
    'settings.editor.autosaveDesc': 'लिखते समय परिवर्तनों को स्वतः सहेजें।',
    'settings.help.title': 'सहायता और निदान',
    'settings.help.shortcuts': 'कीबोर्ड शॉर्टकट',
    'settings.help.about': 'अक्षरस्टूडियो के बारे में',
    'settings.help.diagnostics': 'निदान (डायग्नोस्टिक्स)',

    // Screenplay Elements
    'element.scene_heading': 'दृश्य शीर्षक',
    'element.action': 'एक्शन',
    'element.character': 'पात्र',
    'element.parenthetical': 'कोष्ठक निर्देश',
    'element.dialogue': 'संवाद',
    'element.transition': 'संक्रमण',
    'element.shot': 'शॉट',

    // Welcome Screen
    'welcome.newScript': 'नई स्क्रिप्ट',
    'welcome.openFile': 'फ़ाइल खोलें…',
    'welcome.restoreBackup': 'बैकअप पुनर्स्थापित करें…',
    'welcome.recentScripts': 'हाल की स्क्रिप्ट्स',
    'welcome.noRecent': 'अभी कोई हाल की स्क्रिप्ट नहीं है',
    'welcome.noRecentHint': 'एक नई स्क्रिप्ट बनाएं या कोई मौजूदा .scriptproject अथवा .fountain फ़ाइल खोलें।',
    'welcome.today': 'आज',
    'welcome.yesterday': 'कल',
    'welcome.thisWeek': 'इस सप्ताह',
    'welcome.earlier': 'पहले',
    'welcome.restoreSession': 'पिछला सत्र पुनर्स्थापित करें',

    // Export Modal
    'export.title': 'निर्यात करें',
    'export.area': 'निर्यात क्षेत्र',
    'export.area.entire': 'पूरी स्क्रिप्ट',
    'export.area.pages': 'चयनित पृष्ठ',
    'export.area.scenes': 'चयनित दृश्य',
    'export.area.highlighted': 'हाइलाइट किया गया पाठ',
    'export.area.characters': 'पात्र सूची',
    'export.includeTitlePage': 'शीर्षक पृष्ठ शामिल करें',
    'export.exportPdf': 'PDF निर्यात करें',
    'export.exporting': 'निर्यात हो रहा है…',
    'export.exportedPdf': 'PDF निर्यात हो गया',
    'export.failed': 'निर्यात नहीं हो सका। डिस्क स्थान जांचें और पुनः प्रयास करें।',
    'export.otherFormats': 'अन्य प्रारूप',
    'export.plainText': 'सादा पाठ (.txt)',
    'export.fountain': 'फाउंटेन (.fountain)',
    'export.nativeProject': 'अक्षर प्रोजेक्ट (.scriptproject)',
    'export.databaseBackup': 'पूर्ण डेटाबेस बैकअप',

    // Find & Replace
    'find.placeholder': 'स्क्रिप्ट में खोजें…',
    'find.replacePlaceholder': 'इससे बदलें…',
    'find.caseSensitive': 'अक्षर मिलान',
    'find.wholeWord': 'पूरा शब्द',
    'find.noResults': 'कोई परिणाम नहीं',

    // Custom Dictionary
    'dict.title': 'कस्टम शब्दकोश',
    'dict.empty': 'अभी कोई कस्टम शब्द नहीं है',
    'dict.emptyHint': 'कन्वर्टर को ऐसे नाम, स्थान और वर्तनी सिखाएं जो वह गलत लिखता है। ये ऑफ़लाइन काम करते हैं और टाइप करते ही लागू होते हैं।',
    'dict.romanLabel': 'रोमन वर्तनी',
    'dict.targetLabel': 'लिपि शब्द',
    'dict.addWord': 'शब्द जोड़ें',

    // About Modal
    'about.title': 'परिचय',
    'about.version': 'संस्करण {version}',
    'about.description': 'गुरमुखी, देवनागरी (हिन्दी) और अंग्रेज़ी में लेखकों, पटकथाओं और सिनेमाई कथाओं के लिए निर्मित एक डेस्कटॉप-फ़र्स्ट, लोकल-फ़र्स्ट पटकथा संपादक।',
    'about.createdBy': 'निर्माता',

    // Notifications & Errors
    'notify.saved': 'प्रोजेक्ट सहेजा गया',
    'notify.saveError': 'प्रोजेक्ट सहेजने में विफल',
    'notify.exportSuccess': 'निर्यात सफलतापूर्वक पूर्ण हुआ',
    'notify.exportError': 'निर्यात विफल रहा',
    'notify.languageChanged': 'एप्लिकेशन भाषा अपडेट की गई',

    // Additional Settings, Header, Toolbars & Modals
    'settings.paper.title': 'पृष्ठ प्रारूप',
    'settings.paper.a4': 'A4',
    'settings.paper.letter': 'यूएस लेटर',
    'settings.paper.helpA4': 'A4 डिफ़ॉल्ट है। आकार बदलने से पृष्ठांकन पुनः व्यवस्थित होता है।',
    'settings.paper.helpLetter': 'अमेरिकी प्रोडक्शन के लिए यूएस लेटर मानक है। आकार बदलने से पृष्ठ संख्या बदल सकती है।',
    'settings.theme.helpDark': 'डिफ़ॉल्ट स्टूडियो रूप।',
    'settings.theme.helpDarker': 'गहरा काला रंग। कम रोशनी वाले कमरे में आरामदायक।',
    'settings.theme.helpLight': 'दिन की रोशनी के लिए सफेद पृष्ठ और काला पाठ।',
    'header.projects': 'प्रोजेक्ट्स',
    'header.search': 'खोजें',
    'header.newScript': 'नई स्क्रिप्ट',
    'welcome.subtitle': 'ऑफ़लाइन-फ़र्स्ट पटकथा स्टूडियो',
    'welcome.openRecentHint': 'हाल की स्क्रिप्ट खोलें या कुछ नया शुरू करें।',
    'welcome.deleteProject': 'प्रोजेक्ट हटाएं',
    'export.paperSize': 'पृष्ठ का आकार',
    'export.printTitlePage': 'शीर्षक पृष्ठ शामिल करें',
    'export.characterSheetDesc': 'सभी बोलने वाले पात्रों, संवाद संख्या, शब्द गणना और पहले दृश्य की तालिका बनाता है।',
    'shortcuts.title': 'कीबोर्ड शॉर्टकट',
    'library.title': 'प्रोजेक्ट्स',
    'library.empty': 'अभी कोई सहेजा गया प्रोजेक्ट नहीं है',
    'library.searchPlaceholder': 'प्रोजेक्ट खोजें…',
    'close.title': 'असहेजे परिवर्तन',
    'close.message': 'क्या आप बंद करने से पहले अपने परिवर्तन सहेजना चाहते हैं?',
    'close.saveAndClose': 'सहेजें और बंद करें',
    'close.discard': 'त्यागें',
    'recovery.title': 'सत्र पुनर्प्राप्ति',
    'recovery.restore': 'पुनर्स्थापित करें',
    'recovery.discard': 'त्यागें',
    'keyboard.gurmukhiTitle': 'पंजाबी (गुरमुखी) कीबोर्ड',
    'keyboard.devanagariTitle': 'हिन्दी (देवनागरी) कीबोर्ड',
    'keyboard.shift': 'शिफ्ट',
    'keyboard.space': 'स्पेस',
    'keyboard.backspace': 'बैकस्पेस',

    // Automatic Offline Backup & Recovery (Hindi)
    'backup.navTitle': 'बैकअप',
    'backup.section.schedule': 'स्वचालित बैकअप',
    'backup.frequency.label': 'स्वचालित बैकअप आवृत्ति',
    'backup.frequency.desc': 'आपकी स्थानीय पटकथा लाइब्रेरी, संसाधन, संशोधन और कस्टम शब्दकोश का स्वचालित स्नैपशॉट बनाता है।',
    'backup.frequency.disabled': 'अक्षम',
    'backup.frequency.every_6_hours': 'हर 6 घंटे में',
    'backup.frequency.every_12_hours': 'हर 12 घंटे में',
    'backup.frequency.daily': 'दैनिक',
    'backup.frequency.every_3_days': 'हर 3 दिन में',
    'backup.frequency.weekly': 'साप्ताहिक',
    'backup.status.label': 'स्वचालित बैकअप स्थिति',
    'backup.status.idle': 'तैयार',
    'backup.status.running': 'बैकअप हो रहा है…',
    'backup.status.success': 'सफल',
    'backup.status.failed': 'विफल',
    'backup.status.unavailable': 'गंतव्य उपलब्ध नहीं है',
    'backup.status.disabled': 'स्वचालित बैकअप अक्षम',
    'backup.lastSuccess.label': 'अंतिम सफल बैकअप',
    'backup.lastSuccess.never': 'कभी नहीं',
    'backup.nextScheduled.label': 'अगला निर्धारित बैकअप',
    'backup.nextScheduled.disabled': 'अक्षम',
    'backup.retained.label': 'वर्तमान में सुरक्षित बैकअप',
    'backup.retained.count': '{max} में से {count} सुरक्षित',
    'backup.destination.label': 'वर्तमान बैकअप स्थान',
    'backup.actions.openFolder': 'बैकअप फ़ोल्डर खोलें',
    'backup.actions.changeLocation': 'बैकअप स्थान बदलें',
    'backup.actions.createNow': 'अभी बैकअप बनाएं',
    'backup.actions.creating': 'बैकअप बन रहा है…',
    'backup.actions.restore': 'बैकअप पुनर्स्थापित करें',
    'backup.actions.restoring': 'पुनर्स्थापित हो रहा है…',
    'backup.security.title': 'एन्क्रिप्शन और पुनर्प्राप्ति',
    'backup.security.encryptedAccount': 'खाता-बद्ध AES-256-GCM एन्क्रिप्शन सक्रिय',
    'backup.security.anonymous': 'अनाम मोड (अनएन्क्रिप्टेड, SHA-256 सत्यापित)',
    'backup.passphrase.title': 'क्रॉस-डिवाइस रिकवरी पासफ़्रेज़',
    'backup.passphrase.desc': 'वैकल्पिक पासफ़्रेज़ ताकि एन्क्रिप्टेड बैकअप दूसरे कंप्यूटर या OS रीइंस्टॉल के बाद भी पुनर्स्थापित हो सकें।',
    'backup.passphrase.set': 'रिकवरी पासफ़्रेज़ सेट करें',
    'backup.passphrase.update': 'पासफ़्रेज़ बदलें',
    'backup.passphrase.clear': 'पासफ़्रेज़ हटाएं',
  },

  pa: {
    // Automatic Offline Backup & Recovery (Punjabi / Gurmukhi)
    'backup.navTitle': 'ਬੈਕਅੱਪ',
    'backup.section.schedule': 'ਆਟੋਮੈਟਿਕ ਬੈਕਅੱਪ',
    'backup.frequency.label': 'ਆਟੋਮੈਟਿਕ ਬੈਕਅੱਪ ਅੰਤਰਾਲ',
    'backup.frequency.desc': 'ਤੁਹਾਡੀ ਲੋਕਲ ਸਕ੍ਰਿਪਟ ਲਾਇਬ੍ਰੇਰੀ, ਸੰਪਤੀਆਂ, ਸੋਧਾਂ ਅਤੇ ਕਸਟਮ ਡਿਕਸ਼ਨਰੀ ਦਾ ਆਟੋਮੈਟਿਕ ਸਨੈਪਸ਼ਾਟ ਲੈਂਦਾ ਹੈ।',
    'backup.frequency.disabled': 'ਬੰਦ (Disabled)',
    'backup.frequency.every_6_hours': 'ਹਰ 6 ਘੰਟੇ ਬਾਅਦ',
    'backup.frequency.every_12_hours': 'ਹਰ 12 ਘੰਟੇ ਬਾਅਦ',
    'backup.frequency.daily': 'ਰੋਜ਼ਾਨਾ (Daily)',
    'backup.frequency.every_3_days': 'ਹਰ 3 ਦਿਨ ਬਾਅਦ',
    'backup.frequency.weekly': 'ਹਫ਼ਤਾਵਾਰੀ',
    'backup.status.label': 'ਆਟੋਮੈਟਿਕ ਬੈਕਅੱਪ ਸਥਿਤੀ',
    'backup.status.idle': 'ਤਿਆਰ',
    'backup.status.running': 'ਬੈਕਅੱਪ ਬਣ ਰਿਹਾ ਹੈ…',
    'backup.status.success': 'ਸਫਲ',
    'backup.status.failed': 'ਅਸਫਲ',
    'backup.status.unavailable': 'ਟਿਕਾਣਾ ਉਪਲਬਧ ਨਹੀਂ',
    'backup.status.disabled': 'ਆਟੋਮੈਟਿਕ ਬੈਕਅੱਪ ਬੰਦ',
    'backup.lastSuccess.label': 'ਆਖਰੀ ਸਫਲ ਬੈਕਅੱਪ',
    'backup.lastSuccess.never': 'ਕਦੇ ਨਹੀਂ',
    'backup.nextScheduled.label': 'ਅਗਲਾ ਨਿਰਧਾਰਤ ਬੈਕਅੱਪ',
    'backup.nextScheduled.disabled': 'ਬੰਦ',
    'backup.retained.label': 'ਮੌਜੂਦਾ ਸੁਰੱਖਿਅਤ ਬੈਕਅੱਪ',
    'backup.retained.count': '{max} ਵਿੱਚੋਂ {count} ਸੁਰੱਖਿਅਤ',
    'backup.destination.label': 'ਮੌਜੂਦਾ ਬੈਕਅੱਪ ਟਿਕਾਣਾ',
    'backup.actions.openFolder': 'ਬੈਕਅੱਪ ਫ਼ੋਲਡਰ ਖੋਲ੍ਹੋ',
    'backup.actions.changeLocation': 'ਬੈਕਅੱਪ ਟਿਕਾਣਾ ਬਦਲੋ',
    'backup.actions.createNow': 'ਹੁਣੇ ਬੈਕਅੱਪ ਬਣਾਓ',
    'backup.actions.creating': 'ਬੈਕਅੱਪ ਬਣ ਰਿਹਾ ਹੈ…',
    'backup.actions.restore': 'ਬੈਕਅੱਪ ਰੀਸਟੋਰ ਕਰੋ',
    'backup.actions.restoring': 'ਰੀਸਟੋਰ ਹੋ ਰਿਹਾ ਹੈ…',
    'backup.security.title': 'ਐਨਕ੍ਰਿਪਸ਼ਨ ਅਤੇ ਰਿਕਵਰੀ',
    'backup.security.encryptedAccount': 'ਖਾਤਾ-ਬੱਧ AES-256-GCM ਐਨਕ੍ਰਿਪਸ਼ਨ ਸਰਗਰਮ',
    'backup.security.anonymous': 'ਅਗਿਆਤ ਮੋਡ (ਬਿਨਾਂ ਐਨਕ੍ਰਿਪਸ਼ਨ, SHA-256 ਪ੍ਰਮਾਣਿਤ)',
    'backup.passphrase.title': 'ਕ੍ਰਾਸ-ਡਿਵਾਈਸ ਰਿਕਵਰੀ ਪਾਸਫ੍ਰੇਜ਼',
    'backup.passphrase.desc': 'ਵਿਕਲਪਿਕ ਪਾਸਫ੍ਰੇਜ਼ ਤਾਂ ਜੋ ਐਨਕ੍ਰਿਪਟਡ ਬੈਕਅੱਪ ਕਿਸੇ ਹੋਰ ਕੰਪਿਊਟਰ ਜਾਂ OS ਰੀਇੰਸਟਾਲ ਤੋਂ ਬਾਅਦ ਵੀ ਰੀਸਟੋਰ ਹੋ ਸਕਣ।',
    'backup.passphrase.set': 'ਰਿਕਵਰੀ ਪਾਸਫ੍ਰੇਜ਼ ਸੈੱਟ ਕਰੋ',
    'backup.passphrase.update': 'ਪਾਸਫ੍ਰੇਜ਼ ਬਦਲੋ',
    'backup.passphrase.clear': 'ਪਾਸਫ੍ਰੇਜ਼ ਹਟਾਓ',
  },
} as const;

export type TranslationKey = keyof typeof TRANSLATIONS.en;

export function isValidUILanguage(val: unknown): val is UILanguage {
  return val === 'en' || val === 'hi' || val === 'pa';
}

export function getStoredUILanguage(): UILanguage {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(UI_LANGUAGE_STORAGE_KEY);
      if (isValidUILanguage(saved)) {
        return saved;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_UI_LANGUAGE;
}

export function setStoredUILanguage(lang: UILanguage): UILanguage {
  const valid: UILanguage = isValidUILanguage(lang) ? lang : DEFAULT_UI_LANGUAGE;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, valid);
    }
  } catch {
    // Ignore storage access errors
  }
  if (typeof document !== 'undefined') {
    document.documentElement.lang = valid;
    document.dispatchEvent(new CustomEvent('uilanguagechange', { detail: { language: valid } }));
  }
  return valid;
}

export function translate(
  lang: UILanguage,
  key: TranslationKey,
  vars?: Record<string, string | number>
): string {
  const dict = (TRANSLATIONS[lang] || TRANSLATIONS.en) as Record<string, string>;
  let text: string = dict[key] ?? TRANSLATIONS.en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
  }
  return text;
}
