import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SuiteProvider, useSuite } from '@/lib/suite/store';
import type { Room } from '@/lib/suite/data';
const mock = vi.hoisted(() => ({ world: null as null | Record<string, any>, upsert: vi.fn(), missing: false }));
const UID='onboarding-owner', EMAIL='onboarding@example.invalid';
vi.mock('@/integrations/supabase/client',()=>({supabase:{
  auth:{getSession:async()=>({data:{session:{user:{id:UID}}}}),getUser:async()=>({data:{user:{id:UID,email:EMAIL}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
  from:(table:string)=>({
    upsert:mock.upsert,
    select:()=>({eq:()=>({maybeSingle:async()=>({data:table==='profiles'?{display_name:'Owner Synthetic',company_name:'Synthetic'}:mock.world?{state:mock.world}:null,error:null})})}),
  }),
}}));
vi.mock('@/lib/suite/cloud',()=>({
  loadConfig:async()=>({
    hotels:mock.world&&!mock.missing?mock.world['hotels'].map((h:Record<string,unknown>)=>({...h,id:'db-'+h['id'],key:h['id'],org_owner:UID,archived:false})):[],
    rooms:mock.world&&!mock.missing?mock.world['hotels'].flatMap((h:Record<string,unknown>)=>mock.world!['data'][String(h['id'])].rooms.map((r:Room)=>({...r,hotel_id:'db-'+h['id'],archived:false}))):[],floors:[],
  }),
  myMemberships:async()=>[],overlayHotel:(hotel:unknown,rooms:Room[])=>({hotel,rooms}),persistHotelTimezones:async()=>false,saveRoomConfig:vi.fn(),saveHotelTimezone:vi.fn(),
}));
vi.mock('@/lib/suite/operations',async original=>({...await original<typeof import('@/lib/suite/operations')>(),loadOperations:async()=>({guests:[],reservations:[],tasks:[],incidents:[],room_operations:[]})}));
const input={creationId:'stable-hotel',name:'Hotel Synthetic',address:'Private test',city:'Madrid',category:'4★',floors:[{number:1,name:'First'}],rooms:[{number:'101',floor:1,type:'Doble',capacity:2,rate:100.50,hk:'clean',oos:false} as Room]};
async function mount(){const h=renderHook(useSuite,{wrapper:SuiteProvider});await waitFor(()=>expect(h.result.current.authReady).toBe(true));return h;}
beforeEach(()=>{localStorage.clear();mock.world=null;mock.missing=false;mock.upsert.mockReset();mock.upsert.mockImplementation(async(row:Record<string,any>)=>{mock.world=row['state'];return {error:null};});});
afterEach(cleanup);
describe('hotel onboarding waits for durable confirmation',()=>{
  it('does not install or select a new hotel while its save is pending',async()=>{
    const h=await mount();let release:(v:{error:null})=>void=()=>{};
    mock.upsert.mockImplementation((row:Record<string,any>)=>new Promise(resolve=>{release=v=>{mock.world=row['state'];resolve(v);};}));
    let pending:ReturnType<typeof h.result.current.actions.createHotel>;
    await act(async()=>{pending=h.result.current.actions.createHotel(input);});
    await waitFor(()=>expect(mock.upsert).toHaveBeenCalledTimes(1));
    expect(h.result.current.hotels).toHaveLength(0);
    await act(async()=>{release({error:null});expect(await pending).toBe('stable-hotel');});
    expect(h.result.current.hotel.id).toBe('stable-hotel');expect(h.result.current.s.rooms[0]?.rate).toBe(100.50);
  });
  it('returns failure without a phantom hotel when the write is rejected, then retries the same key',async()=>{
    const h=await mount();mock.upsert.mockResolvedValueOnce({error:{code:'P0001',message:'Plan hotel limit exceeded'}});
    await act(async()=>{expect(await h.result.current.actions.createHotel(input)).toBeUndefined();});
    expect(h.result.current.hotels).toHaveLength(0);
    await act(async()=>{expect(await h.result.current.actions.createHotel(input)).toBe('stable-hotel');});
    expect(mock.world?.['hotels']).toHaveLength(1);expect(h.result.current.hotels).toHaveLength(1);
  });
  it('does not confirm when relational readback is incomplete; retry does not duplicate the hotel',async()=>{
    const h=await mount();mock.missing=true;
    await act(async()=>{expect(await h.result.current.actions.createHotel(input)).toBeUndefined();});
    expect(h.result.current.hotels).toHaveLength(0);mock.missing=false;
    await act(async()=>{expect(await h.result.current.actions.createHotel(input)).toBe('stable-hotel');});
    expect(mock.world?.['hotels']).toHaveLength(1);
  });
  it('reloads the confirmed establishment and rooms from saved world and relational data',async()=>{
    const h=await mount();await act(async()=>{expect(await h.result.current.actions.createHotel(input)).toBe('stable-hotel');});h.unmount();
    const next=await mount();expect(next.result.current.hotel.name).toBe(input.name);expect(next.result.current.s.rooms[0]).toMatchObject({number:'101',capacity:2,rate:100.50});
  });
  it('rejects invalid capacity or duplicate room numbers before any save',async()=>{
    const h=await mount();
    await act(async()=>{
      expect(await h.result.current.actions.createHotel({...input,rooms:[...input.rooms,...input.rooms]})).toBeUndefined();
      expect(await h.result.current.actions.createHotel({...input,rooms:input.rooms.map(r=>({...r,capacity:0}))})).toBeUndefined();
    });
    expect(mock.upsert).not.toHaveBeenCalled();
  });
});
