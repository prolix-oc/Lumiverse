import { Users, MapPin, Package, Landmark, Lightbulb, Calendar, type LucideProps } from "lucide-react";

const ENTITY_ICONS: Record<string, typeof Lightbulb> = {
  character: Users,
  location: MapPin,
  item: Package,
  faction: Landmark,
  concept: Lightbulb,
  event: Calendar,
};

export default function CortexEntityIcon({ entityType, ...props }: LucideProps & { entityType: string }) {
  const Icon = Object.hasOwn(ENTITY_ICONS, entityType) ? ENTITY_ICONS[entityType] : Lightbulb;
  return <Icon {...props} />;
}
