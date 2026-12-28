-- AlterTable
ALTER TABLE "branch_courses" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "branches" ADD COLUMN     "geofenceEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "geofenceLatitude" DOUBLE PRECISION,
ADD COLUMN     "geofenceLongitude" DOUBLE PRECISION,
ADD COLUMN     "geofenceRadiusMeters" INTEGER NOT NULL DEFAULT 200;
