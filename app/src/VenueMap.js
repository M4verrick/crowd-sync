import { useRef, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';
import Svg, { Circle, G, Line, Rect, Text as SvgText } from 'react-native-svg';
import { colors } from './theme';

// Schematic venue drawn in venue metres (no map tiles, so no map API key).
// Meaning never rests on colour alone: sectors show numbers, your sector is outlined and labelled,
// closed exits are crossed out and say "CLOSED".
// Room around the venue for exit labels, in metres.
const MX = 16;
const MY = 9;
const font = Platform.OS === 'web' ? 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif' : undefined;

export default function VenueMap({ venue, highlight, counts, points, queues, me, targetExit, onPressVenue, label }) {
  const [width, setWidth] = useState(0);
  const box = useRef(null);
  const totalW = venue.width + 2 * MX;
  const totalH = venue.height + 2 * MY;
  const height = width * (totalH / totalW);

  const press = (e) => {
    if (!onPressVenue) return;
    const { pageX, pageY } = e.nativeEvent;
    box.current?.measure((_x, _y, w, h, left, top) => {
      onPressVenue(((pageX - left) / w) * totalW - MX, ((pageY - top) / h) * totalH - MY);
    });
  };

  return (
    <Pressable
      ref={box}
      onPress={press}
      disabled={!onPressVenue}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityRole={onPressVenue ? 'button' : 'image'}
      accessibilityLabel={label}
      style={{ width: '100%' }}
    >
      <View style={{ height }}>
        {width > 0 && (
          <Svg width={width} height={height} viewBox={`${-MX} ${-MY} ${totalW} ${totalH}`} fontFamily={font}>
            <Rect x={0} y={0} width={venue.width} height={venue.height} fill={colors.night} stroke={colors.muted} strokeWidth={0.6} />
            <Rect x={venue.width * 0.2} y={venue.height * 0.25} width={venue.width * 0.6} height={venue.height * 0.5} fill={colors.pitch} rx={3} />
            <SvgText x={venue.width / 2} y={venue.height / 2 + 2} fill={colors.muted} fontSize={5} textAnchor="middle">PITCH</SvgText>

            {venue.sectors.map((s) => {
              const n = counts?.[s.id];
              const density = n == null || !s.capacity ? 0 : Math.min(n / s.capacity, 1);
              const mine = s.id === highlight;
              return (
                <G key={s.id}>
                  <Rect
                    x={s.x} y={s.y} width={s.w} height={s.h} rx={1.5}
                    fill={colors.hivis} fillOpacity={0.08 + density * 0.6}
                    stroke={mine ? colors.ink : colors.line} strokeWidth={mine ? 1.2 : 0.4}
                    strokeDasharray={mine ? '3 1.5' : undefined}
                  />
                  <SvgText x={s.x + s.w / 2} y={s.y + s.h / 2 - (n == null ? -2 : 0)} fill={colors.ink} fontSize={6} fontWeight="700" textAnchor="middle">
                    {s.id}
                  </SvgText>
                  {n != null && (
                    <SvgText x={s.x + s.w / 2} y={s.y + s.h / 2 + 6} fill={colors.ink} fontSize={4.2} textAnchor="middle">
                      {`${n}/${s.capacity}`}
                    </SvgText>
                  )}
                  {mine && (
                    <SvgText x={s.x + s.w / 2} y={s.y + s.h - 1.5} fill={colors.ink} fontSize={4.2} fontWeight="700" textAnchor="middle">
                      YOUR SECTOR
                    </SvgText>
                  )}
                </G>
              );
            })}

            {points?.map(([x, y], i) => <Circle key={i} cx={x} cy={y} r={0.7} fill={colors.ink} />)}

            {venue.exits.map((e) => {
              const target = e.id === targetExit;
              const size = target ? 7 : 5;
              // Label sits outside the venue wall the exit is on; a closed exit says so in words.
              const side = e.y <= 0 ? 'top' : e.y >= venue.height ? 'bottom' : e.x <= 0 ? 'left' : 'right';
              const lx = side === 'left' ? -MX / 2 : side === 'right' ? venue.width + MX / 2 : e.x;
              const ly = side === 'top' ? -MY / 2 + 1 : side === 'bottom' ? venue.height + MY / 2 + 1 : e.y - 5;
              return (
                <G key={e.id}>
                  {target && <Circle cx={e.x} cy={e.y} r={7} fill="none" stroke={colors.ink} strokeWidth={1} />}
                  <Rect x={e.x - size / 2} y={e.y - size / 2} width={size} height={size} fill={e.open ? colors.go : '#555'} stroke={colors.ink} strokeWidth={0.4} />
                  {!e.open && (
                    <G stroke={colors.ink} strokeWidth={0.8}>
                      <Line x1={e.x - 2.5} y1={e.y - 2.5} x2={e.x + 2.5} y2={e.y + 2.5} />
                      <Line x1={e.x + 2.5} y1={e.y - 2.5} x2={e.x - 2.5} y2={e.y + 2.5} />
                    </G>
                  )}
                  <SvgText x={side === 'top' || side === 'bottom' ? lx + (e.open ? 5 : 9) : lx} y={ly}
                    fill={e.open ? colors.ink : colors.danger} fontSize={4.4} fontWeight="700" textAnchor="middle">
                    {e.open ? e.id : `${e.id} CLOSED`}
                  </SvgText>
                  {queues?.[e.id] > 0 && (side === 'top' || side === 'bottom' ? (
                    <SvgText x={e.x + 10} y={ly} fill={colors.wait} fontSize={4.2} fontWeight="700">{`${queues[e.id]} waiting`}</SvgText>
                  ) : (
                    <>
                      <SvgText x={lx} y={e.y + 8} fill={colors.wait} fontSize={4.2} fontWeight="700" textAnchor="middle">{queues[e.id]}</SvgText>
                      <SvgText x={lx} y={e.y + 12} fill={colors.wait} fontSize={3.4} fontWeight="700" textAnchor="middle">waiting</SvgText>
                    </>
                  ))}
                </G>
              );
            })}

            {me && (
              <G>
                <Circle cx={me.x} cy={me.y} r={3.2} fill="none" stroke={colors.hivis} strokeWidth={1} />
                <Circle cx={me.x} cy={me.y} r={1.4} fill={colors.hivis} />
                <SvgText x={me.x} y={me.y - 4.5} fill={colors.ink} fontSize={4.2} fontWeight="700" textAnchor="middle">YOU</SvgText>
              </G>
            )}
          </Svg>
        )}
      </View>
    </Pressable>
  );
}
