/**
 * sampleScreenplay.ts - Realistic Fictional Bilingual Punjabi & English Screenplay
 *
 * Title: ਅੰਮ੍ਰਿਤਸਰ ਫਾਈਲਜ਼ (The Amritsar Files)
 * Author: ਹਰਮਨਦੀਪ ਸਿੰਘ (Harmandeep Singh)
 * Description: High-intensity cybercrime investigation screenplay demonstrating:
 * - Bilingual Gurmukhi & English dialogue
 * - Standard Screenplay elements (Scene Heading, Action, Character, Parenthetical, Dialogue, Transition)
 * - Multi-scene flow for Scene Navigation testing
 * - Complex Gurmukhi conjuncts, tippi, bindi, addak, and stacked matras
 */

import { ScriptProject, ScriptDraft, ScreenplayBlock, TitleMetadata } from '../types/screenplay';
import { generateId, CURRENT_SCHEMA_VERSION } from '../core/model/ProjectModel';

export const SAMPLE_TITLE_METADATA: TitleMetadata = {
  title: 'ਅੰਮ੍ਰਿਤਸਰ ਫਾਈਲਜ਼ (The Amritsar Files)',
  author: 'ਹਰਮਨਦੀਪ ਸਿੰਘ (Harmandeep Singh)',
  basedOn: 'ਸੱਚੀਆਂ ਘਟਨਾਵਾਂ ਤੇ ਆਧਾਰਿਤ (Based on True Events)',
  rights: '© 2026 AkharStudio Cinema Productions. All Rights Reserved.',
  contact: 'screenwriter@amritsarfiles.com',
};

export const SAMPLE_SCREENPLAY_BLOCKS: ScreenplayBlock[] = [
  // Scene 1 - Golden Temple Promenade
  {
    id: 'sb-01',
    type: 'scene_heading',
    text: 'EXT. GOLDEN TEMPLE COMPLEX - NIGHT',
  },
  {
    id: 'sb-02',
    type: 'action',
    text: 'ਮੀਂਹ ਦੀ ਹਲਕੀ ਫੁਹਾਰ ਪਵਿੱਤਰ ਸਰੋਵਰ ਦੇ ਸ਼ਾਂਤ ਪਾਣੀ ਉੱਤੇ ਡਿੱਗ ਰਹੀ ਹੈ। The reflection of the illuminated Golden Temple ripples softly in the dark water. A high-resolution CCTV camera pans silently across the marble parikrama from the northern gate.',
  },
  {
    id: 'sb-03',
    type: 'action',
    text: 'INSPECTOR JAGJIT SINGH (45, dark trench coat over formal uniform, holding an iPhone with a cracked screen) ਤੇਜ਼ ਕਦਮਾਂ ਨਾਲ ਪਰਿਕਰਮਾ ਵੱਲ ਵਧਦਾ ਹੈ। His wireless walkie-talkie crackles with high-frequency static.',
  },
  {
    id: 'sb-04',
    type: 'character',
    text: 'RADIO VOICE (O.S.)',
  },
  {
    id: 'sb-05',
    type: 'dialogue',
    text: 'ਸਰ, Section 302 IPC ਦਾ ਮਾਮਲਾ ਦਰਜ ਹੋ ਗਿਆ ਹੈ। VIP security protocol active ਹੈ, media reporters ਬਾਹਰ ਪਹੁੰਚ ਚੁੱਕੇ ਹਨ।',
  },
  {
    id: 'sb-06',
    type: 'character',
    text: 'JAGJIT',
  },
  {
    id: 'sb-07',
    type: 'parenthetical',
    text: '(quietly into the microphone)',
  },
  {
    id: 'sb-08',
    type: 'dialogue',
    text: 'ਮੈਂ ਦੋ ਮਿੰਟ ਵਿੱਚ ਪਹੁੰਚ ਰਿਹਾ ਹਾਂ। Nobody touches the crime scene until I verify the forensic seals personally.',
  },
  {
    id: 'sb-09',
    type: 'transition',
    text: 'CUT TO:',
  },

  // Scene 2 - Kotwali Police Station
  {
    id: 'sb-10',
    type: 'scene_heading',
    text: 'INT. KOTWALI POLICE STATION - CONTINUOUS',
  },
  {
    id: 'sb-11',
    type: 'action',
    text: 'A crowded police control room buzzing with landline phones and old oscillating ceiling fans. Constables are rapidly typing bilingual FIR reports on Dell monitors. SHO HARPREET SINGH (52, stern Punjabi officer with graying mustache) sits behind an oak desk piled with thick case files.',
  },
  {
    id: 'sb-12',
    type: 'character',
    text: 'HARPREET',
  },
  {
    id: 'sb-13',
    type: 'dialogue',
    text: 'ਆ ਗਿਆ ਜਗਜੀਤ? ਬੈਠੋ। ਮਾਮਲਾ ਬਹੁਤ ਗੁੰਝਲ਼ਦਾਰ ਤੇ ਨਾਜ਼ੁਕ ਹੈ। The digital evidence from the central server room has been severely compromised.',
  },
  {
    id: 'sb-14',
    type: 'character',
    text: 'JAGJIT',
  },
  {
    id: 'sb-15',
    type: 'dialogue',
    text: 'ਕਿਸੇ ਨੇ ਅੰਦਰੋਂ ਹੀ encrypted hard drive ਕੱਢੀ ਹੈ। CCTV footage ਵਿੱਚ ਇੱਕ ਸ਼ੱਕੀ ਨਜ਼ਰ ਆ ਰਿਹਾ ਹੈ ਜਿਸਨੇ ਕਾਲੀ ਹੂਡੀ ਪਾਈ ਹੋਈ ਸੀ।',
  },
  {
    id: 'sb-16',
    type: 'character',
    text: 'HARPREET',
  },
  {
    id: 'sb-17',
    type: 'parenthetical',
    text: '(leaning forward, lowering his tone)',
  },
  {
    id: 'sb-18',
    type: 'dialogue',
    text: 'ਇਹ ਕੋਈ ਆਮ ਚੋਰੀ ਨਹੀਂ ਜਗਜੀਤ। This is an orchestrated conspiracy targeting the high-profile cyber crime cell. ਮੁਲਜ਼ਮਾਂ ਕੋਲ ਪੁਲਿਸ ਵਿਭਾਗ ਦੇ encrypted passwords ਪਹਿਲਾਂ ਹੀ ਮੌਜੂਦ ਸਨ। ਉਨ੍ਹਾਂ ਨੇ ਜਾਣਬੁੱਝ ਕੇ ਰਾਤ ਦੇ ਤਿੰਨ ਵਜੇ ਦਾ ਸਮਾਂ ਚੁਣਿਆ ਤਾਂ ਜੋ power backup switch ਹੋਣ ਵੇਲੇ security alarm ਬੰਦ ਰਹਿਣ। ਸਾਡੇ ਕੋਲ ਸਿਰਫ਼ ਬਾਰਾਂ ਘੰਟੇ ਹਨ ਮੁੱਖ ਮੁਲਜ਼ਮ ਨੂੰ Sri Guru Ram Dass Jee International Airport ਪਹੁੰਚਣ ਤੋਂ ਰੋਕਣ ਲਈ। ਜੇਕਰ ਉਹ ਦੇਸ਼ ਛੱਡ ਗਿਆ, ਤਾਂ ਪੰਜਾਬ ਪੁਲਿਸ ਦੀ ਸਾਖ ਮਿੱਟੀ ਵਿੱਚ ਮਿਲ ਜਾਵੇਗੀ। You have full field authority under Special Investigation Team protocol. ਅਸੀਂ ਕਿਸੇ ਵੀ ਕੀਮਤ ਉੱਤੇ ਇਹ ਡਾਟਾ ਲੀਕ ਨਹੀਂ ਹੋਣ ਦੇ ਸਕਦੇ, ਭਾਵੇਂ ਸਾਨੂੰ ਪੂਰੇ ਸ਼ਹਿਰ ਦੀ ਨਾਕਾਬੰਦੀ ਕਰਨੀ ਪਵੇ। Every exit from this jurisdiction must remain under strict 24-hour tactical surveillance.',
  },
  {
    id: 'sb-19',
    type: 'action',
    text: 'ਜਗਜੀਤ ਕੇਸ ਫਾਈਲ ਖੋਲ੍ਹਦਾ ਹੈ। He examines the printed cyber forensic logs and blue wax stamp markings. ਪੰਨੇ ਦੇ ਸਿਖ਼ਰ ਉੱਤੇ ਲਾਲ ਸਿਆਹੀ ਨਾਲ ਇੱਕ ਨੰਬਰ ਲਿਖਿਆ ਹੋਇਆ ਹੈ: Crime Case #84/2026.',
  },

  // Scene 3 - Heritage Street Confrontation
  {
    id: 'sb-20',
    type: 'scene_heading',
    text: 'EXT. HERITAGE STREET - DAWN',
  },
  {
    id: 'sb-21',
    type: 'action',
    text: 'The historic promenade is shrouded in thick winter mist. ਸਵੇਰ ਦੀ ਠੰਢੀ ਹਵਾ ਚੱਲ ਰਹੀ ਹੈ। ਇੱਕ ਕਾਲੇ ਰੰਗ ਦੀ Mahindra Scorpio ਤੇਜ਼ ਰਫ਼ਤਾਰ ਨਾਲ ਚੌਕ ਵੱਲ ਮੁੜਦੀ ਹੈ। Jagjit stands near an old brass tea stall, observing the surveillance drone hovering silently overhead.',
  },
  {
    id: 'sb-22',
    type: 'character',
    text: 'JAGJIT',
  },
  {
    id: 'sb-23',
    type: 'dialogue',
    text: 'ਗੱਡੀ ਨੰਬਰ PB-02-AX-9912 GPS ਉੱਤੇ track ਹੋ ਗਈ ਹੈ। Tactical Team Bravo, block the northern exit immediately!',
  },
  {
    id: 'sb-24',
    type: 'action',
    text: 'The Scorpio suddenly screeches to an aggressive halt against the cobblestones. The rear passenger doors fly open. Two masked operatives wearing dark jackets leap out, clutching heavy metallic briefcases.',
  },
  {
    id: 'sb-25',
    type: 'character',
    text: 'SUSPECT (O.S.)',
  },
  {
    id: 'sb-26',
    type: 'dialogue',
    text: 'ਭੱਜੋ! ਪੁਲਿਸ ਆ ਗਈ ਹੈ! ਫਾਇਰਿੰਗ ਸ਼ੁਰੂ ਕਰੋ!',
  },
  {
    id: 'sb-27',
    type: 'action',
    text: 'ਗੋਲੀਆਂ ਚੱਲਣ ਦੀ ਤੇਜ਼ ਆਵਾਜ਼ ਨਾਲ ਸਵੇਰ ਦਾ ਸੰਨਾਟਾ ਟੁੱਟ ਜਾਂਦਾ ਹੈ। Sparks fly off the antique red-sandstone pillars of the heritage facade. Jagjit dives behind a reinforced concrete barrier, drawing his 9mm Glock service pistol.',
  },
  {
    id: 'sb-28',
    type: 'character',
    text: 'JAGJIT',
  },
  {
    id: 'sb-29',
    type: 'parenthetical',
    text: '(breathless, reloading magazine while taking cover)',
  },
  {
    id: 'sb-30',
    type: 'dialogue',
    text: 'ਵਾਹਿਗੁਰੂ ਮਿਹਰ ਕਰੇ। ਅਸੀਂ ਕਿਸੇ ਵੀ ਹਾਲਤ ਵਿੱਚ ਨਿਰਦੋਸ਼ ਸ਼ਹਿਰੀਆਂ ਦਾ ਨੁਕਸਾਨ ਨਹੀਂ ਹੋਣ ਦੇਵਾਂਗੇ। Every officer under my command knows the sacred oath of duty: "ਸਰਬੱਤ ਦਾ ਭਲਾ" ਅਤੇ ਨਿਆਂ ਦੀ ਅਟੁੱਟ ਰੱਖਿਆ। ਜਦੋਂ ਤੱਕ ਮੁਕੰਮਲ ਸੱਚਾਈ ਸਾਹਮਣੇ ਨਹੀਂ ਆਉਂਦੀ, ਮੇਰਾ ਹਰ ਇੱਕ ਸਾਹ ਇਸ ਪਵਿੱਤਰ ਧਰਤੀ ਦੇ ਅਮਨ-ਕਾਨੂੰਨ ਲਈ ਸਮਰਪਿਤ ਰਹੇਗਾ। ਕ੍ਰਿੱਪਾ ਰੱਖਿਓ ਸੱਚੇ ਪਾਤਸ਼ਾਹ, ਇਹ ਇਮਤਿਹਾਨ ਧਰਮ, ਇਮਾਨਦਾਰੀ ਅਤੇ ਸੱਚ ਦੀ ਪਰਖ ਦਾ ਹੈ। The evidence stored in that rugged metallic briefcase will either completely vindicate our entire department or expose the darkest network of institutional corruption this state has ever encountered.',
  },
  {
    id: 'sb-31',
    type: 'action',
    text: 'A deafening smoke grenade detonation echoes down the narrow lane. Thick white smoke billows into the air, obscuring visibility. Jagjit charges through the haze, his eyes locked on the escaping suspect silhouette.',
  },

  // Scene 4 - Abandoned Textile Mill
  {
    id: 'sb-32',
    type: 'scene_heading',
    text: 'INT. ABANDONED TEXTILE MILL - CONTINUOUS',
  },
  {
    id: 'sb-33',
    type: 'action',
    text: 'Shafts of dusty dawn light cut through broken corrugated roof panels. Giant rusty iron looms stand like skeletal giants in the damp gloom. Water drips rhythmically from overhead pipes.',
  },
  {
    id: 'sb-34',
    type: 'character',
    text: 'JAGJIT',
  },
  {
    id: 'sb-35',
    type: 'dialogue',
    text: 'ਹਥਿਆਰ ਹੇਠਾਂ ਸੁੱਟ ਦਿਓ! You are surrounded by the Quick Reaction Team on all perimeter sides.',
  },
  {
    id: 'sb-36',
    type: 'character',
    text: 'SUSPECT',
  },
  {
    id: 'sb-37',
    type: 'dialogue',
    text: 'ਬਹੁਤ ਦੇਰ ਹੋ ਚੁੱਕੀ ਹੈ ਇੰਸਪੈਕਟਰ ਸਾਹਿਬ। The encrypted biometric file has already been uploaded to a secure Swiss cloud server.',
  },
  {
    id: 'sb-38',
    type: 'action',
    text: 'The suspect swiftly raises a compact submachine gun. Jagjit fires two precise shots. The weapon clatters against the greasy concrete floor. The suspect collapses heavily against an iron stanchion.',
  },
  {
    id: 'sb-39',
    type: 'action',
    text: 'ਜਗਜੀਤ ਹੌਲੀ-ਹੌਲੀ ਅੱਗੇ ਵਧਦਾ ਹੈ। The screen of the suspect\'s military-grade Toughbook glows with a completed status: \'Data Transfer 100% Successful\'. A faint, mocking smile lingers on the suspect\'s bloody lips as distant emergency sirens echo from the streets.',
  },
  {
    id: 'sb-40',
    type: 'transition',
    text: 'FADE OUT.',
  },
];

/**
 * Creates the complete sample ScriptProject for the web demo.
 */
export function createSampleScreenplayProject(): ScriptProject {
  const masterDraftId = 'draft-master';
  const polishDraftId = 'draft-polish';

  const masterDraft: ScriptDraft = {
    id: masterDraftId,
    name: '✧ Master Draft (ਮੁੱਖ ਡਰਾਫਟ)',
    isMain: true,
    createdAt: '2026-11-20T10:00:00.000Z',
    modifiedAt: new Date().toISOString(),
    blocks: JSON.parse(JSON.stringify(SAMPLE_SCREENPLAY_BLOCKS)),
  };

  const polishDraft: ScriptDraft = {
    id: polishDraftId,
    name: 'Production Polish (ਪ੍ਰੋਡਕਸ਼ਨ ਸੰਸ਼ੋਧਨ)',
    isMain: false,
    createdAt: '2026-11-22T14:30:00.000Z',
    modifiedAt: '2026-11-23T16:00:00.000Z',
    blocks: JSON.parse(JSON.stringify(SAMPLE_SCREENPLAY_BLOCKS.slice(0, 20))),
  };

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id: 'proj-amritsar-files',
    title: 'ਅੰਮ੍ਰਿਤਸਰ ਫਾਈਲਜ਼ (The Amritsar Files)',
    metadata: { ...SAMPLE_TITLE_METADATA },
    settings: {
      paperSize: 'a4',
      contdSetting: 'both',
      language: 'pa',
      spellcheck: false,
      showWordCount: true,
      highlightCharacters: {
        enabled: true,
        color: 'rgba(167, 139, 250, 0.35)',
        selectedCharacters: ['JAGJIT', 'HARPREET'],
      },
    },
    activeDraftId: masterDraftId,
    drafts: [masterDraft, polishDraft],
    revision: 1,
    lastSavedRevision: 1,
  };
}
