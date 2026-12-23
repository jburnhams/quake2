import { BinaryWriter, ServerCommand, TempEntity, Vec3 } from '@quake2ts/shared';
import { Entity } from '@quake2ts/game';

/**
 * Writes a server command and its arguments to a BinaryWriter.
 * This handles the serialization of generic arguments passed to multicast/unicast
 * into the specific binary format expected by the protocol.
 */
export function writeServerCommand(writer: BinaryWriter, event: ServerCommand, ...args: any[]): void {
    writer.writeByte(event);

    switch (event) {
        case ServerCommand.print: {
            // args: [level: number, text: string]
            const level = args[0] as number;
            const text = args[1] as string;
            writer.writeByte(level);
            writer.writeString(text);
            break;
        }

        case ServerCommand.centerprint: {
            // args: [text: string]
            const text = args[0] as string;
            writer.writeString(text);
            break;
        }

        case ServerCommand.stufftext: {
            // args: [text: string]
            const text = args[0] as string;
            writer.writeString(text);
            break;
        }

        case ServerCommand.sound: {
            // args: [flags, soundNum, volume?, attenuation?, offset?, ent?, pos?]
            const flags = args[0] as number;
            const soundNum = args[1] as number;
            const volume = args[2] as number | undefined;
            const attenuation = args[3] as number | undefined;
            const offset = args[4] as number | undefined;
            const ent = args[5] as number | undefined;
            const pos = args[6] as Vec3 | undefined;

            writer.writeByte(flags);
            writer.writeByte(soundNum);

            if (flags & 1) { // SND_VOLUME
                writer.writeByte(volume || 0);
            }
            if (flags & 2) { // SND_ATTENUATION
                writer.writeByte(attenuation || 0);
            }
            if (flags & 16) { // SND_OFFSET
                writer.writeByte(offset || 0);
            }
            if (flags & 8) { // SND_ENT
                writer.writeShort(ent || 0);
            }
            if (flags & 4) { // SND_POS
                if (pos) {
                    writer.writePos(pos);
                } else {
                    writer.writePos({x:0, y:0, z:0});
                }
            }
            break;
        }

        case ServerCommand.muzzleflash: {
            // args: [entityIndex: number, flashType: number]
            const entIndex = args[0] as number;
            const flashType = args[1] as number;
            writer.writeShort(entIndex);
            writer.writeByte(flashType);
            break;
        }

        case ServerCommand.temp_entity: {
            // args: [type: TempEntity, ...params]
            const type = args[0] as TempEntity;
            writer.writeByte(type);
            writeTempEntity(writer, type, args.slice(1));
            break;
        }

        case ServerCommand.damage: {
            // [Paril-KEX] svc_damage: args [count, (encoded, dir) * count]
            const count = args[0] as number;
            writer.writeByte(count);
            for (let i = 0; i < count; i++) {
                writer.writeByte(args[1 + i * 2] as number);
                writer.writeDir(args[2 + i * 2] as Vec3);
            }
            break;
        }

        default:
            console.warn(`writeServerCommand: Unhandled command ${event}`);
            break;
    }
}

function writeTempEntity(writer: BinaryWriter, type: TempEntity, args: any[]): void {
    switch (type) {
        case TempEntity.ROCKET_EXPLOSION:
        case TempEntity.GRENADE_EXPLOSION:
        case TempEntity.EXPLOSION1:
        case TempEntity.EXPLOSION2:
        case TempEntity.ROCKET_EXPLOSION_WATER:
        case TempEntity.GRENADE_EXPLOSION_WATER:
        case TempEntity.BFG_EXPLOSION:
        case TempEntity.BFG_BIGEXPLOSION:
        case TempEntity.PLASMA_EXPLOSION:
        case TempEntity.PLAIN_EXPLOSION:
        case TempEntity.TRACKER_EXPLOSION:
        case TempEntity.BOSSTPORT:
        case TempEntity.CHAINFIST_SMOKE:
        case TempEntity.TELEPORT_EFFECT:
        case TempEntity.DBALL_GOAL:
        case TempEntity.NUKEBLAST:
        case TempEntity.EXPLOSION1_BIG:
        case TempEntity.EXPLOSION1_NP:
        case TempEntity.EXPLOSION1_NL:
        case TempEntity.EXPLOSION2_NL:
        case TempEntity.BERSERK_SLAM:
        case TempEntity.WIDOWSPLASH:
            // Format: [pos]
            writer.writePos(args[0] as Vec3);
            break;

        case TempEntity.BLASTER:
        case TempEntity.FLECHETTE:
        case TempEntity.BLUEHYPERBLASTER_KEX:
            // Format: [pos, dir]
            writer.writePos(args[0] as Vec3);
            writer.writeDir(args[1] as Vec3);
            break;

        case TempEntity.RAILTRAIL:
        case TempEntity.DEBUGTRAIL:
        case TempEntity.BUBBLETRAIL:
        case TempEntity.BUBBLETRAIL2:
        case TempEntity.BFG_LASER:
        case TempEntity.BFG_ZAP:
        case TempEntity.LIGHTNING_BEAM:
            // Format: [start, end]
            writer.writePos(args[0] as Vec3);
            writer.writePos(args[1] as Vec3);
            break;

        case TempEntity.LIGHTNING:
            // Format: [srcEnt, destEnt, start, end]
            writer.writeShort(entityIndex(args[0]));
            writer.writeShort(entityIndex(args[1]));
            writer.writePos(args[2] as Vec3);
            writer.writePos(args[3] as Vec3);
            break;

        case TempEntity.LASER_SPARKS:
        case TempEntity.WELDING_SPARKS:
        case TempEntity.TUNNEL_SPARKS:
            // Format: [count, pos, dir, color?]
            // Q2: writeByte(count), writePos(start), writeDir(normal), writeByte(skin/color)
            writer.writeByte(args[0] as number);
            writer.writePos(args[1] as Vec3);
            writer.writeDir(args[2] as Vec3);
            writer.writeByte(args[3] as number || 0);
            break;

        case TempEntity.STEAM: {
            // Format: [nextId, count, pos, dir, color, magnitude, duration?]
            // Matches NetworkMessageParser TE_STEAM layout (id, count, pos, dir, color, magnitude, optional duration)
            const nextId = (args[0] as number) ?? -1;
            writer.writeShort(nextId);
            writer.writeByte(((args[1] as number) ?? 32) & 0xff);
            writer.writePos(args[2] as Vec3);
            writer.writeDir(args[3] as Vec3);
            writer.writeByte(((args[4] as number) ?? 8) & 0xff);
            writer.writeShort((args[5] as number) ?? 75);
            if (nextId !== -1) {
                writer.writeLong((args[6] as number) ?? 1000);
            }
            break;
        }

        case TempEntity.HEATBEAM_SPARKS:
        case TempEntity.HEATBEAM_STEAM:
            // the game sends a position and a direction (the count and colour are the client's)
            writer.writePos(args[0] as Vec3);
            writer.writeDir(args[1] as Vec3);
            break;

        case TempEntity.HEATBEAM:
        case TempEntity.MONSTER_HEATBEAM:
        case TempEntity.PARASITE_ATTACK:
        case TempEntity.MEDIC_CABLE_ATTACK:
            // Format: [entIndex, start, end]
            // args[0] is Entity usually
            writer.writeShort(entityIndex(args[0]));
            writer.writePos(args[1] as Vec3);
            writer.writePos(args[2] as Vec3);
            break;

        case TempEntity.GUNSHOT:
        case TempEntity.BLOOD:
        case TempEntity.SPARKS:
        case TempEntity.BULLET_SPARKS:
        case TempEntity.SCREEN_SPARKS:
        case TempEntity.SHIELD_SPARKS:
        // CL_ParseTEnt reads these as a point and a direction too; until 2026-12-03 they were not
        // written at all (only the type byte), so a shotgun blast or a hit on a monster that
        // bleeds green left the rest of the packet unreadable (found by the fuzzer's scene check)
        case TempEntity.SHOTGUN:
        case TempEntity.GREENBLOOD:
        case TempEntity.MOREBLOOD:
        case TempEntity.ELECTRIC_SPARKS:
        case TempEntity.BLASTER2:
            // Format: [pos, dir]
            writer.writePos(args[0] as Vec3);
            writer.writeDir(args[1] as Vec3);
            break;

        case TempEntity.POWER_SPLASH:
            // the rerelease's: the entity whose power armor ran out, and 1 for a screen
            writer.writeShort((args[0] as Entity | undefined)?.index ?? 0);
            writer.writeByte(args[1] as number || 0);
            break;

        case TempEntity.WIDOWBEAMOUT:
            // Format: [id, pos]
            writer.writeShort(args[0] as number);
            writer.writePos(args[1] as Vec3);
            break;

        case TempEntity.SPLASH:
            // Format: [count, pos, dir, color]
            writer.writeByte(args[0] as number);
            writer.writePos(args[1] as Vec3);
            writer.writeDir(args[2] as Vec3);
            writer.writeByte(args[3] as number || 0);
            break;

        default:
            console.warn(`writeTempEntity: Unhandled TempEntity ${type}`);
            break;
    }
}

/** An entity argument as the wire carries it: a live Entity's index, or the number a recorded event kept. */
function entityIndex(arg: unknown): number {
    if (typeof arg === 'number') return arg;
    return (arg as Entity | undefined)?.index ?? 0;
}

/** A temp entity's points, as the client's effects read them (CL_ParseTEnt's pos, dir and pos2). */
export interface TempEntityFields {
    readonly pos: Vec3;
    readonly dir?: Vec3;
    readonly pos2?: Vec3;
    /** A splash's or sparks' particle count and palette colour (CL_ParseTEnt's cnt and r). */
    readonly cnt?: number;
    readonly color?: number;
    /** The entity a cable attack comes from. */
    readonly ent?: number;
}

/**
 * The points of a temp entity the game multicast, laid out as writeTempEntity writes them, for a
 * client in the same process that reads the event without a network message in between.
 */
export function tempEntityFields(type: TempEntity, args: readonly unknown[]): TempEntityFields | undefined {
    switch (type) {
        case TempEntity.RAILTRAIL:
        case TempEntity.DEBUGTRAIL:
        case TempEntity.BUBBLETRAIL:
        case TempEntity.BUBBLETRAIL2:
        case TempEntity.BFG_LASER:
        case TempEntity.BFG_ZAP:
        case TempEntity.LIGHTNING_BEAM:
            return { pos: args[0] as Vec3, pos2: args[1] as Vec3 };
        case TempEntity.LIGHTNING:
            return { pos: args[2] as Vec3, pos2: args[3] as Vec3, ent: entityIndex(args[0]) };
        case TempEntity.POWER_SPLASH: {
            const ent = args[0] as Entity | undefined;
            return { pos: ent?.origin ?? { x: 0, y: 0, z: 0 }, ent: ent?.index ?? 0, cnt: (args[1] as number) & 0xff };
        }
        case TempEntity.WIDOWBEAMOUT:
            return { pos: args[1] as Vec3, ent: args[0] as number };
        case TempEntity.LASER_SPARKS:
        case TempEntity.WELDING_SPARKS:
        case TempEntity.TUNNEL_SPARKS:
        case TempEntity.SPLASH:
            // count and colour are bytes on the wire (a laser passes its whole skinnum, 0xf2f2f0f0)
            return { pos: args[1] as Vec3, dir: args[2] as Vec3, cnt: (args[0] as number) & 0xff, color: ((args[3] as number) || 0) & 0xff };
        case TempEntity.STEAM:
            return {
                ent: (args[0] as number) ?? -1,
                cnt: ((args[1] as number) ?? 32) & 0xff,
                pos: args[2] as Vec3,
                dir: args[3] as Vec3,
                color: ((args[4] as number) ?? 8) & 0xff,
            };
        case TempEntity.HEATBEAM:
        case TempEntity.MONSTER_HEATBEAM:
        case TempEntity.PARASITE_ATTACK:
        case TempEntity.MEDIC_CABLE_ATTACK:
            return { pos: args[1] as Vec3, pos2: args[2] as Vec3, ent: entityIndex(args[0]) };
        default: {
            const pos = args[0] as Vec3 | undefined;
            if (!pos || typeof pos !== 'object') return undefined;
            const dir = args[1] as Vec3 | undefined;
            return dir && typeof dir === 'object' ? { pos, dir } : { pos };
        }
    }
}
