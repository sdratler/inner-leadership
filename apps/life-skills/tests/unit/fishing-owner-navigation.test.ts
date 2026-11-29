import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it,vi} from 'vitest';
vi.mock('next/navigation',()=>({useRouter:()=>({replace:vi.fn(),push:vi.fn(),refresh:vi.fn()}),useSearchParams:()=>new URLSearchParams(),usePathname:()=>'/en/app/calendar'}));
import {WorkspaceShell,type WorkspaceShellProps} from '../../src/ui/workspace/workspace-shell.tsx';
import {CalendarWorkspace} from '../../src/features/calendar/workspace.tsx';
import {NativePeopleWorkspace} from '../../src/features/contact-ops/native-people-workspace.tsx';
import type {PeopleResponse} from '../../src/features/contact-ops/server/people-http.ts';

const caseId='11111111-1111-4111-8111-111111111111';
function shell(props:Omit<WorkspaceShellProps,'children'>){
  const full={...props,children:'Real authorized detail'};
  return renderToStaticMarkup(createElement(WorkspaceShell,full));
}
for(const locale of ['en','he'] as const){
  it(`${locale}: verified owner shared navigation is trip/account only, without leaking entity context into the trip link`,()=>{
    const html=shell({locale,role:'practitioner',fishingOwner:true,
      pathname:`/${locale}/app/calendar`,caseId,selectedClient:true,mode:'live',languageHref:`/${locale==='en'?'he':'en'}/app/calendar`});
    const sidebar=html.slice(html.indexOf('<aside'),html.indexOf('</aside>'));
    expect(sidebar).toContain(`href="/${locale}/trips/owner"`);
    expect(sidebar).toContain(`href="/${locale}/app/settings/account"`);
    expect(sidebar).not.toMatch(/app\/(clients|marketing|payments|feedback|reports)/);
    expect(html).not.toContain(`/${locale}/sample`);
    expect(html).not.toContain(`/trips/owner?`);
    expect(html).toContain('Real authorized detail');
  });
  it(`${locale}: independent practitioners retain their existing navigation and synthetic entry`,()=>{
    const html=shell({locale,role:'practitioner',pathname:`/${locale}/app/calendar`,languageHref:'/'});
    expect(html).toContain(`/${locale}/sample`);expect(html).toContain(`/${locale}/app/clients`);
    expect(html).not.toContain(`/${locale}/trips/owner`);
  });
  it(`${locale}: passing a presentation prop cannot turn a parent into a Fishing owner`,()=>{
    const html=shell({locale,role:'parent',fishingOwner:true,pathname:`/${locale}/family`,languageHref:'/'});
    expect(html).not.toContain(`/${locale}/trips/owner`);expect(html).toContain(`/${locale}/family/schedule`);
  });
  it(`${locale}: the actual retained real Calendar omits DEMO controls, while ordinary Calendar keeps them`,()=>{
    const props={locale,role:'practitioner' as const,initialDate:'2030-01-06',initialView:'week' as const,initialCaseId:caseId,selectedClientContext:true};
    const owner=renderToStaticMarkup(createElement(CalendarWorkspace,{...props,allowDemo:false,initialMode:'demo'}));
    expect(owner).not.toContain('calendar-mode');expect(owner).not.toContain('DEMO');
    const other=renderToStaticMarkup(createElement(CalendarWorkspace,props));
    expect(other).toContain('calendar-mode');expect(other).toContain('DEMO');
  });
  it(`${locale}: retained native People removes its DEMO switch and does not initialize in demo mode`,()=>{
    const initial:Extract<PeopleResponse,{source:'native'}>={source:'native',authorityEpoch:1,page:{items:[],total:0,page:1,pages:1,pageSize:12}};
    const props={locale,view:'all' as const,initial,onSheet:vi.fn()};
    const owner=renderToStaticMarkup(createElement(NativePeopleWorkspace,{...props,allowDemo:false,initialMode:'demo'}));
    expect(owner).not.toContain('DEMO');
    expect(renderToStaticMarkup(createElement(NativePeopleWorkspace,props))).toContain('DEMO');
  });
}
