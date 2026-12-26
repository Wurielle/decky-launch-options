import { DialogBody, SidebarNavigation, SteamSpinner } from "@decky/ui"
import { useMachine } from "@zag-js/react"
import {
  connectMasterDetail,
  masterDetailMachine,
} from "launch-options-core/machines"
import { FaPlus, FaCodeBranch } from "react-icons/fa"
import { usePlugin } from "../../../components/plugin-provider"
import {
  CreateEnvironmentVariableMergeContent,
  useCreateEnvironmentVariableMerge,
} from "../../../components/create-environment-variable-merge-form"
import { UpdateEnvironmentVariableMergeForm } from "../../../components/update-environment-variable-merge-form"
import { managerItemKey, routes } from "launch-options-core/shared"

export function EnvironmentVariableMergesPage() {
  const { settings, loading } = usePlugin()
  const api = connectMasterDetail(
    useMachine(masterDetailMachine, {
      settings,
      collection: "environmentVariableMerges",
    }),
  )
  // Optimistic additions and rollbacks remount the keyed sidebar.
  const create = useCreateEnvironmentVariableMerge()
  if (loading) return <SteamSpinner width="100%" height="100%" />

  const route = routes.environmentVariableMergesManagerItem
  return (
    <SidebarNavigation
      key={api.navKey}
      title={"Environment variable merges"}
      showTitle={true}
      disableRouteReporting={true}
      page={route(api.isNew ? "new" : managerItemKey(api.selectedId))}
      onPageRequested={(page) =>
        api.select(
          api.items.find(({ id }) => route(managerItemKey(id)) === page)?.id ??
            null,
        )
      }
      pages={[
        {
          icon: <FaPlus />,
          title: "New merge",
          identifier: "new-environment-variable-merge",
          route: route("new"),
          content: (
            <DialogBody>
              <CreateEnvironmentVariableMergeContent api={create} />
            </DialogBody>
          ),
        },
        ...api.items.map(({ id, title }) => ({
          icon: <FaCodeBranch />,
          title,
          identifier: managerItemKey(id),
          route: route(managerItemKey(id)),
          content: (
            <DialogBody>
              <UpdateEnvironmentVariableMergeForm key={id} id={id} />
            </DialogBody>
          ),
        })),
      ]}
    />
  )
}
