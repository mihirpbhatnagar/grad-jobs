import { Suspense } from "react";
import { ListingSkeleton, RoleListing } from "@/components/RoleListing";

export default function EntryLevelPage(props: PageProps<"/entry-level">) {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 pb-24 pt-6 sm:px-6">
      <Suspense fallback={<ListingSkeleton />}>
        <RoleListing
          searchParams={props.searchParams}
          scope="entry"
          path="/entry-level"
          title="Entry-level roles"
          lead={(total) => `${total.toLocaleString("en-GB")} entry-level ${total === 1 ? "job that isn't a graduate scheme" : "jobs that aren't graduate schemes"}: sales, marketing, partnerships, commercial, sport and AI. Most start within weeks of an offer, so check the start date`}
        />
      </Suspense>
    </main>
  );
}
