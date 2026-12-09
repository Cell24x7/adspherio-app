import type { ReactNode } from 'react';
import {
  Area,
  AreaChart as RechartsAreaChart,
  Bar,
  BarChart as RechartsBarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart as RechartsLineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { BRAND_COLORS, CHART_COLORS } from '@/lib/brand';

export interface ChartSeries {
  key: string;
  label: string;
}

export interface ChartProps<T extends Record<string, unknown>> {
  data: readonly T[];
  xKey: keyof T & string;
  series: readonly ChartSeries[];
  height?: number;
  /** Formats axis and tooltip values (for example ₹ or compact numbers). */
  formatValue?: (value: number) => string;
  formatX?: (value: string) => string;
  /** Shown instead of the chart when there is no data. */
  empty?: ReactNode;
}

const axisStyle = { fontSize: 12, fill: BRAND_COLORS.mutedText };
const tooltipStyle = { borderRadius: 8, border: `1px solid ${BRAND_COLORS.border}`, fontSize: 12 };
/** Series colours in brand order: blue, orange, navy, then the status colours. */
const colorAt = (index: number) =>
  CHART_COLORS[index] ?? [BRAND_COLORS.success, BRAND_COLORS.warning][index % 2]!;

function Frame({ height, children }: { height: number; children: ReactNode }) {
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        {children as React.ReactElement}
      </ResponsiveContainer>
    </div>
  );
}

function common<T extends Record<string, unknown>>(props: ChartProps<T>) {
  const format = props.formatValue ?? ((value: number) => value.toLocaleString('en-IN'));
  // Widened on purpose: Recharts types `dataKey` from the row type and rejects a generic key.
  const xKey: string = props.xKey;
  return [
    <CartesianGrid key="grid" stroke={BRAND_COLORS.border} vertical={false} />,
    <XAxis
      key="x"
      dataKey={xKey}
      tick={axisStyle}
      tickLine={false}
      axisLine={false}
      tickFormatter={props.formatX}
    />,
    <YAxis
      key="y"
      tick={axisStyle}
      tickLine={false}
      axisLine={false}
      width={64}
      tickFormatter={format}
    />,
    <Tooltip
      key="tip"
      contentStyle={tooltipStyle}
      formatter={(value) => format(Number(value))}
      labelFormatter={(label: unknown) => {
        const text = typeof label === 'string' || typeof label === 'number' ? String(label) : '';
        return props.formatX ? props.formatX(text) : text;
      }}
    />,
    ...(props.series.length > 1 ? [<Legend key="legend" wrapperStyle={{ fontSize: 12 }} />] : []),
  ];
}

/** Line chart wrapper (UI-04). */
export function LineChart<T extends Record<string, unknown>>(props: ChartProps<T>) {
  if (!props.data.length && props.empty) return <>{props.empty}</>;
  return (
    <Frame height={props.height ?? 280}>
      <RechartsLineChart data={[...props.data]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        {common(props)}
        {props.series.map((series, index) => (
          <Line
            key={series.key}
            type="monotone"
            dataKey={series.key}
            name={series.label}
            stroke={colorAt(index)}
            strokeWidth={2}
            dot={false}
          />
        ))}
      </RechartsLineChart>
    </Frame>
  );
}

/** Bar chart wrapper (UI-04). */
export function BarChart<T extends Record<string, unknown>>(props: ChartProps<T>) {
  if (!props.data.length && props.empty) return <>{props.empty}</>;
  return (
    <Frame height={props.height ?? 280}>
      <RechartsBarChart data={[...props.data]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        {common(props)}
        {props.series.map((series, index) => (
          <Bar
            key={series.key}
            dataKey={series.key}
            name={series.label}
            fill={colorAt(index)}
            radius={[4, 4, 0, 0]}
          />
        ))}
      </RechartsBarChart>
    </Frame>
  );
}

/** Area chart wrapper (UI-04). */
export function AreaChart<T extends Record<string, unknown>>(props: ChartProps<T>) {
  if (!props.data.length && props.empty) return <>{props.empty}</>;
  return (
    <Frame height={props.height ?? 280}>
      <RechartsAreaChart data={[...props.data]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        {common(props)}
        {props.series.map((series, index) => (
          <Area
            key={series.key}
            type="monotone"
            dataKey={series.key}
            name={series.label}
            stroke={colorAt(index)}
            fill={colorAt(index)}
            fillOpacity={0.12}
            strokeWidth={2}
          />
        ))}
      </RechartsAreaChart>
    </Frame>
  );
}
