import * as echarts from 'echarts/core';
import { LineChart, PieChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useEffect, useRef, useState } from 'react';
import { Activity } from 'lucide-react';
import { time, compact, money, title, type Data } from './api';
echarts.use([LineChart, PieChart, GridComponent, TooltipComponent, CanvasRenderer]);
const colors = ['#83c9a5', '#76baff', '#b69aff', '#ffca75', '#ff899f', '#97abae'];
const tooltip = {
  renderMode: 'richText',
  backgroundColor: '#242b2d',
  borderColor: '#455052',
  textStyle: { color: '#f2f6f5' },
};
function Plot({ option }: { option: Data }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const chart = echarts.init(el.current!);
    chart.setOption(option);
    const resize = new ResizeObserver(() => chart.resize());
    resize.observe(el.current!);
    return () => {
      resize.disconnect();
      chart.dispose();
    };
  }, [option]);
  return <div className="plot" ref={el} />;
}
function Empty() {
  return (
    <div className="chartEmpty">
      <Activity size={24} />
      暂无数据
    </div>
  );
}
export default function Charts({ o, days }: { o: Data; days: number }) {
  const [metric, set] = useState('tokens');
  const points = Array.from({ length: days }, (_, i) =>
    time(Date.now() - (days - 1 - i) * 86400000).slice(0, 10),
  );
  const data = points.map((x) => o.daily.find((r: Data) => r.day === x)?.[metric] || 0);
  const models: Data[] = o.models.filter((x: Data) => x.tokens > 0);
  const groups = models.slice(0, 5).map((x) => ({ name: title(x.title), value: x.tokens }));
  if (models.length > 5)
    groups.push({ name: '其他', value: models.slice(5).reduce((s, x) => s + x.tokens, 0) });
  return (
    <div className="graphs">
      <section className="panel">
        <div className="between">
          <h3>用量趋势</h3>
          <div className="tabs small">
            {[
              ['tokens', 'Token'],
              ['requests', '请求'],
              ['cost', '费用'],
            ].map(([k, t]) => (
              <button key={k} className={metric === k ? 'selected' : ''} onClick={() => set(k)}>
                {t}
              </button>
            ))}
          </div>
        </div>
        {o.period.requests ? (
          <Plot
            option={{
              grid: { top: 27, right: 24, bottom: 35, left: 12, containLabel: true },
              color: [colors[0]],
              tooltip: {
                ...tooltip,
                trigger: 'axis',
                valueFormatter: (v: number) => (metric === 'cost' ? money(v) : v.toLocaleString()),
              },
              xAxis: {
                data: points.map((d) => d.slice(5).replace('-', '/')),
                boundaryGap: false,
                axisLine: { show: false },
                axisTick: { show: false },
                axisLabel: { margin: 16, color: '#9eaead', hideOverlap: true },
              },
              yAxis: {
                type: 'value',
                splitNumber: 4,
                axisLabel: {
                  formatter: (n: number) => (metric === 'cost' ? money(n) : compact(n)),
                  color: '#9eaead',
                },
                splitLine: { lineStyle: { color: '#343d40', type: 'dashed' } },
              },
              series: [
                {
                  type: 'line',
                  smooth: 0.19,
                  data,
                  showSymbol: days === 7,
                  symbol: 'circle',
                  symbolSize: 6,
                  lineStyle: { width: 2.5 },
                  areaStyle: {
                    color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                      { offset: 0, color: 'rgba(131, 201, 165, 0.32)' },
                      { offset: 1, color: 'rgba(131, 201, 165, 0)' },
                    ]),
                  },
                },
              ],
            }}
          />
        ) : (
          <Empty />
        )}
      </section>
      <section className="panel">
        <h3>
          模型分布 <small>按 Token</small>
        </h3>
        {groups.length ? (
          <div className="donut">
            <Plot
              option={{
                color: colors,
                tooltip: { ...tooltip, trigger: 'item' },
                series: [
                  {
                    type: 'pie',
                    radius: ['63%', '82%'],
                    padAngle: 2,
                    data: groups,
                    label: { show: false },
                    itemStyle: { borderRadius: 3 },
                  },
                ],
              }}
            />
            <div>
              {groups.map((x, i) => (
                <div className="legend" key={i}>
                  <i style={{ background: colors[i] }} />
                  {x.name}
                  <b>{((100 * x.value) / o.period.tokens).toFixed(1)}%</b>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <Empty />
        )}
      </section>
    </div>
  );
}
