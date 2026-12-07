/** Per-team / per-competition soccer alert criteria (Favorites → Football). */
import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import type { AppColors } from '../../context/ThemeContext';
import { useLanguage, type TFunc } from '../../context/LanguageContext';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Slider from '@react-native-community/slider';
import { BasketballToggle } from '../basketball-toggle';
import type { SoccerFollowConfig } from '../../types/soccer';

export function SoccerCriteriaEditor({
  config,
  notifyAtKickoff,
  onChangeConfig,
  onChangeNotifyAtKickoff,
  colors,
  t,
}: {
  config: SoccerFollowConfig;
  notifyAtKickoff: boolean;
  onChangeConfig: (c: SoccerFollowConfig) => void;
  onChangeNotifyAtKickoff: (v: boolean) => void;
  colors: AppColors;
  t: TFunc;
}) {
  // Football-themed toggle — green ⚽ instead of orange 🏀
  const FbToggle = (props: React.ComponentProps<typeof BasketballToggle>) =>
    <BasketballToggle {...props} emoji="⚽" />;

  const { isHebrew } = useLanguage();
  const dr = config.drama_radar   ?? { enabled: true,  threshold: 7.0 };
  const ld = config.late_drama    ?? { enabled: false, max_diff: 1, last_minutes: 15 };
  const mm = config.match_moments ?? { enabled: false, kickoff: true, goals: true, halftime: true, second_half: true, red_cards: true, penalties: true, match_end: true, lineups: false, reminder_minutes: 0, alert_type: 'silent' as const };
  const cp = config.card_penalty  ?? { enabled: false, red_card: true, penalty: true };
  const sn = config.sensation     ?? { enabled: false };
  const cb = config.comeback      ?? { enabled: false };
  const bc = config.big_chance    ?? { enabled: false, sensitivity: 'medium' as const };

  const setDr = (v: typeof dr) => onChangeConfig({ ...config, drama_radar: v });
  const setLd = (v: typeof ld) => onChangeConfig({ ...config, late_drama: v });
  const setMm = (v: typeof mm) => onChangeConfig({ ...config, match_moments: v });
  const setCp = (v: typeof cp) => onChangeConfig({ ...config, card_penalty: v });
  const setSn = (enabled: boolean) => onChangeConfig({ ...config, sensation: { enabled } });
  const setCb = (enabled: boolean) => onChangeConfig({ ...config, comeback: { enabled } });
  const setBc = (v: typeof bc) => onChangeConfig({ ...config, big_chance: v });

  const drBandColor = dr.threshold >= 8 ? colors.orange : dr.threshold >= 5 ? colors.accentBlue : colors.textMuted;
  const card = { backgroundColor: colors.card, borderRadius: 10, borderWidth: 1 as const, borderColor: colors.border, padding: 12, marginBottom: 6 };
  const row  = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10 };
  const lbl  = { fontSize: 10 as const, fontWeight: '800' as const, color: colors.textMuted, letterSpacing: isHebrew ? 0 : 1.5, marginTop: 10, marginBottom: 2 } as const;
  const pill = (active: boolean) => ({
    flex: 1 as const, paddingVertical: 9, borderRadius: 10, borderWidth: 1 as const,
    alignItems: 'center' as const,
    backgroundColor: active ? colors.orange : 'transparent',
    borderColor: active ? colors.orange : colors.border,
  });

  return (
    <View style={{ gap: 2, marginTop: 8 }}>

      {/* ── Drama Radar ── */}
      <View style={card}>
        <View style={row}>
          <Ionicons name="radio-outline" size={18} color={dr.enabled ? colors.orange : colors.textMuted} style={{ width: 22 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colors.textPrimary }}>{t('soccer.alarm.dramaRadar')}</Text>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>{t('soccer.alarm.dramaRadarSub')}</Text>
          </View>
          <FbToggle value={dr.enabled} onValueChange={v => setDr({ ...dr, enabled: v })} />
        </View>
        {dr.enabled && (
          <>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={lbl}>{t('drama.radar.threshold')}</Text>
              <Text style={{ fontSize: 18, fontWeight: '800', color: drBandColor }}>{dr.threshold.toFixed(1)}</Text>
            </View>
            <Slider value={dr.threshold} minimumValue={5.0} maximumValue={9.5} step={0.5}
              onValueChange={v => setDr({ ...dr, threshold: v })}
              minimumTrackTintColor={drBandColor} maximumTrackTintColor={colors.border} thumbTintColor={drBandColor} />
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 10, color: colors.textMuted }}>5.0</Text>
              <Text style={{ fontSize: 10, color: colors.textMuted }}>9.5</Text>
            </View>
          </>
        )}
      </View>

      {/* ── Late Drama ── */}
      <View style={card}>
        <View style={row}>
          <Ionicons name="time-outline" size={18} color={ld.enabled ? colors.orange : colors.textMuted} style={{ width: 22 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colors.textPrimary }}>{t('soccer.alarm.lateDrama')}</Text>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>{t('soccer.alarm.lateDramaSub')}</Text>
          </View>
          <FbToggle value={ld.enabled} onValueChange={v => setLd({ ...ld, enabled: v })} />
        </View>
        {ld.enabled && (
          <>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={lbl}>{t('soccer.alarm.ldMaxDiff')}</Text>
              <Text style={{ fontSize: 16, fontWeight: '800', color: colors.orange }}>{ld.max_diff === 0 ? t('soccer.alarm.tiedOnly') : `≤ ${ld.max_diff}`}</Text>
            </View>
            <Slider value={ld.max_diff} minimumValue={0} maximumValue={3} step={1}
              onValueChange={v => setLd({ ...ld, max_diff: Math.round(v) })}
              minimumTrackTintColor={colors.orange} maximumTrackTintColor={colors.border} thumbTintColor={colors.orange} />
            <Text style={lbl}>{t('soccer.alarm.ldLastMin')}</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
              {[15, 30, 45].map(m => (
                <TouchableOpacity key={m} style={pill(ld.last_minutes === m)} onPress={() => setLd({ ...ld, last_minutes: m })}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: ld.last_minutes === m ? '#fff' : colors.textMuted }}>{t('ux.lastMin', m)}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </>
        )}
      </View>

      {/* ── Match Moments ── */}
      <View style={card}>
        <View style={row}>
          <Ionicons name="list-outline" size={18} color={mm.enabled ? colors.orange : colors.textMuted} style={{ width: 22 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colors.textPrimary }}>{t('soccer.alarm.matchMoments')}</Text>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>{t('soccer.alarm.matchMomentsSub')}</Text>
          </View>
          <FbToggle value={mm.enabled} onValueChange={v => setMm({ ...mm, enabled: v })} />
        </View>
        {mm.enabled && (
          <>
            {([
              ['kickoff',     mm.kickoff,     (v: boolean) => setMm({ ...mm, kickoff: v }),     'soccer.alarm.mm.kickoff'],
              ['goals',       mm.goals,       (v: boolean) => setMm({ ...mm, goals: v }),       'soccer.alarm.mm.goals'],
              ['halftime',    mm.halftime,    (v: boolean) => setMm({ ...mm, halftime: v }),    'soccer.alarm.mm.halftime'],
              ['second_half', mm.second_half, (v: boolean) => setMm({ ...mm, second_half: v }), 'soccer.alarm.mm.secondHalf'],
              ['red_cards',   mm.red_cards,   (v: boolean) => setMm({ ...mm, red_cards: v }),   'soccer.alarm.mm.redCards'],
              ['penalties',   mm.penalties,   (v: boolean) => setMm({ ...mm, penalties: v }),   'soccer.alarm.mm.penalties'],
              ['match_end',   mm.match_end,   (v: boolean) => setMm({ ...mm, match_end: v }),   'soccer.alarm.mm.matchEnd'],
              ['lineups',     mm.lineups,     (v: boolean) => setMm({ ...mm, lineups: v }),     'soccer.alarm.mm.lineups'],
            ] as [string, boolean, (v: boolean) => void, string][]).map(([key, val, setter, tk]) => (
              <View key={key} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, marginTop: 4 }}>
                <Text style={{ flex: 1, fontSize: 13, fontWeight: '600', color: colors.textPrimary }}>{t(tk)}</Text>
                <FbToggle value={val} onValueChange={setter} />
              </View>
            ))}
            <Text style={lbl}>{t('soccer.alarm.mm.reminder')}</Text>
            <View style={{ flexDirection: 'row', gap: 6, marginTop: 6 }}>
              {[0, 15, 30, 60].map(m => (
                <TouchableOpacity key={m} style={pill(mm.reminder_minutes === m)} onPress={() => setMm({ ...mm, reminder_minutes: m })}>
                  <Text style={{ fontSize: 12, fontWeight: '700', color: mm.reminder_minutes === m ? '#fff' : colors.textMuted }}>{m === 0 ? t('soccer.alarm.mm.noReminder') : `${m}'`}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </>
        )}
      </View>

      {/* ── Card & Penalty ── */}
      <View style={card}>
        <View style={row}>
          <Ionicons name="alert-circle-outline" size={18} color={cp.enabled ? colors.orange : colors.textMuted} style={{ width: 22 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colors.textPrimary }}>{t('soccer.alarm.cardPenalty')}</Text>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>{t('soccer.alarm.cardPenaltySub')}</Text>
          </View>
          <FbToggle value={cp.enabled} onValueChange={v => setCp({ ...cp, enabled: v })} />
        </View>
        {cp.enabled && (
          <>
            {([
              [cp.red_card, (v: boolean) => setCp({ ...cp, red_card: v }), 'soccer.alarm.cp.redCard'],
              [cp.penalty,  (v: boolean) => setCp({ ...cp, penalty: v }),  'soccer.alarm.cp.penalty'],
            ] as [boolean, (v: boolean) => void, string][]).map(([val, setter, tk], i) => (
              <View key={i} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, marginTop: 4 }}>
                <Text style={{ flex: 1, fontSize: 13, fontWeight: '600', color: colors.textPrimary }}>{t(tk)}</Text>
                <FbToggle value={val as boolean} onValueChange={setter as (v: boolean) => void} />
              </View>
            ))}
          </>
        )}
      </View>

      {/* ── Sensation ── */}
      <View style={card}>
        <View style={row}>
          <Ionicons name="star-outline" size={18} color={sn.enabled ? colors.orange : colors.textMuted} style={{ width: 22 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colors.textPrimary }}>{t('soccer.alarm.sensation')}</Text>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>{t('soccer.alarm.sensationSub')}</Text>
          </View>
          <FbToggle value={sn.enabled} onValueChange={setSn} />
        </View>
      </View>

      {/* ── Comeback ── */}
      <View style={card}>
        <View style={row}>
          <Ionicons name="arrow-up-circle-outline" size={18} color={cb.enabled ? colors.orange : colors.textMuted} style={{ width: 22 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colors.textPrimary }}>{t('soccer.alarm.comeback')}</Text>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>{t('soccer.alarm.comebackSub')}</Text>
          </View>
          <FbToggle value={cb.enabled} onValueChange={setCb} />
        </View>
      </View>

      {/* ── Big Chance ── */}
      <View style={card}>
        <View style={row}>
          <Ionicons name="flash-outline" size={18} color={bc.enabled ? colors.orange : colors.textMuted} style={{ width: 22 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colors.textPrimary }}>{t('soccer.alarm.bigChance')}</Text>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>{t('soccer.alarm.bigChanceSub')}</Text>
          </View>
          <FbToggle value={bc.enabled} onValueChange={v => setBc({ ...bc, enabled: v })} />
        </View>
        {bc.enabled && (
          <>
            <Text style={lbl}>{t('soccer.alarm.sensitivity')}</Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
              {(['low', 'medium', 'high'] as const).map(s => (
                <TouchableOpacity key={s} style={pill(bc.sensitivity === s)} onPress={() => setBc({ ...bc, sensitivity: s })}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: bc.sensitivity === s ? '#fff' : colors.textMuted }}>{t(`soccer.alarm.sens.${s}`)}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </>
        )}
      </View>

      {/* ── Notify at Kickoff ── */}
      <View style={card}>
        <View style={row}>
          <Ionicons name="flag-outline" size={18} color={notifyAtKickoff ? colors.orange : colors.textMuted} style={{ width: 22 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: colors.textPrimary }}>{t('ux.fav.notifyKickoff')}</Text>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}>{t('ux.fav.notifyKickoffSub')}</Text>
          </View>
          <FbToggle value={notifyAtKickoff} onValueChange={onChangeNotifyAtKickoff} />
        </View>
      </View>

    </View>
  );
}
