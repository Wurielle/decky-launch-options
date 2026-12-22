import { DialogBody, SidebarNavigation, SteamSpinner } from "@decky/ui"
import { useMachine } from "@zag-js/react"
import {
  connectMasterDetail,
  masterDetailMachine,
} from "../../../core/machines"
import { FaPlus, FaCodeBranch } from "react-icons/fa"
import { usePlugin } from "../../../components/plugin-provider"
import { CreateEnvironmentVariableMergeForm } from "../../../components/create-environment-variable-merge-form"
import { UpdateEnvironmentVariableMergeForm } from "../../../components/update-environment-variable-merge-form"
import { routes } from "../../../core/shared"

export function EnvironmentVariableMergesPage() {
  const { settings, loading } = usePlugin()
  const api = connectMasterDetail(
    useMachine(masterDetailMachine, {
      settings,
      collection: "environmentVariableMerges",
    }),
  )
  if (loading) return <SteamSpinner width="100%" height="100%" />

  const route = routes.environmentVariableMergesManagerItem
  return (
    <SidebarNavigation
      key={api.navKey}
      title={"Environment variable merges"}
      showTitle={true}
      disableRouteReporting={true}
      page={route(api.selectedId)}
      onPageRequested={(page) =>
        api.select(api.items.find(({ id }) => route(id) === page)?.id ?? "new")
      }
      pages={[
        {
          icon: <FaPlus />,
          title: "New merge",
          identifier: "new-environment-variable-merge",
          route: route("new"),
          content: (
            <DialogBody>
              <CreateEnvironmentVariableMergeForm />
            </DialogBody>
          ),
        },
        ...api.items.map(({ id, title }) => ({
          icon: <FaCodeBranch />,
          title,
          identifier: id,
          route: route(id),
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
